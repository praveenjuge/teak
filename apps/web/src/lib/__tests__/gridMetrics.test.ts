import { describe, expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { asFetch } from "@/__tests__/helpers/testDoubles";
import {
  exportGridFirstPage,
  GRID_FIRST_PAGE_METRIC,
  metricsUrl,
} from "../gridMetrics";

describe("exportGridFirstPage", () => {
  it.live("sends this load's one value to the Core Worker's OTLP proxy", () =>
    Effect.gen(function* () {
      const sent: { body: string; url: string }[] = [];
      const fakeFetch = asFetch((input, init) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const request = new Request(input, init);
            const body = yield* Effect.promise(() => request.text());
            sent.push({ body, url: request.url });
            return new Response("{}", { status: 200 });
          })
        )
      );
      const http = Layer.succeed(FetchHttpClient.Fetch, fakeFetch).pipe(
        Layer.provideMerge(FetchHttpClient.layer)
      );
      yield* exportGridFirstPage({
        apiBase: "https://teak.test/api/",
        durationMs: 840,
        labels: { device: "desktop", navigation: "navigate", view: "all" },
        version: "1.1.2",
      }).pipe(Effect.provide(http));
      expect(sent).toHaveLength(1);
      expect(sent[0]?.url).toBe("https://teak.test/api/otlp/v1/metrics");
      const body = JSON.parse(sent[0]?.body ?? "{}");
      const scope = body.resourceMetrics[0].scopeMetrics[0];
      expect(scope.metrics).toHaveLength(1);
      const metric = scope.metrics[0];
      expect(metric.name).toBe(GRID_FIRST_PAGE_METRIC);
      const point = metric.histogram.dataPoints[0];
      expect(Number(point.count)).toBe(1);
      expect(point.sum).toBe(840);
      const labels = Object.fromEntries(
        point.attributes.map(
          (entry: { key: string; value: { stringValue?: string } }) => [
            entry.key,
            entry.value.stringValue,
          ]
        )
      );
      expect(labels).toMatchObject({
        device: "desktop",
        navigation: "navigate",
        view: "all",
      });
    })
  );

  test("builds the proxy URL from the API base", () => {
    expect(metricsUrl("https://teakvault.com/api")).toBe(
      "https://teakvault.com/api/otlp/v1/metrics"
    );
  });
});

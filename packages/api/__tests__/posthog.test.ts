import { describe, expect, mock } from "bun:test";
import { POSTHOG_INGEST_HOST } from "@teak/shared/telemetry/posthog";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createPostHogBatch } from "../src/posthog";

const asFetch = <Impl extends (...args: never[]) => unknown>(
  impl: Impl
): Impl & typeof fetch =>
  Object.assign(impl, { preconnect: () => undefined }) as unknown as Impl &
    typeof fetch;

const okFetch = () =>
  asFetch(
    mock((_url: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(Response.json({ status: 1 }))
    )
  );

const sentBody = (fetch: ReturnType<typeof okFetch>) =>
  JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));

describe("PostHog batch", () => {
  it.live("never fetches without a project token", () =>
    Effect.gen(function* () {
      const fetch = okFetch();
      const batch = createPostHogBatch({ fetch, lib: "test", token: " " });
      batch.capture({ distinctId: "user_1", event: "card_created" });
      batch.captureException(new Error("boom"));

      expect(batch.enabled).toBe(false);
      expect(yield* batch.flush).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    })
  );

  it.live("sends every queued event in one batch request", () =>
    Effect.gen(function* () {
      const fetch = okFetch();
      const batch = createPostHogBatch({
        fetch,
        lib: "teak-test",
        token: "phc",
      });
      batch.capture({
        distinctId: "user_1",
        event: "card_created",
        properties: { card_type: "link" },
        set: { email: "owner@example.com" },
      });
      batch.capture({ event: "card_processing_completed" });

      expect(yield* batch.flush).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[0]).toBe(`${POSTHOG_INGEST_HOST}/batch/`);
      const body = sentBody(fetch);
      expect(body.api_key).toBe("phc");
      expect(body.batch).toHaveLength(2);
      expect(body.batch[0]).toMatchObject({
        distinct_id: "user_1",
        event: "card_created",
        properties: {
          $geoip_disable: true,
          $lib: "teak-test",
          $set: { email: "owner@example.com" },
          card_type: "link",
        },
      });
      expect(
        body.batch[1].properties.$process_person_profile,
        "ownerless events must not create a person"
      ).toBe(false);
      expect(batch.size).toBe(0);
      expect(yield* batch.flush).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    })
  );

  it.live(
    "leaves GeoIP on only for a batch sent from the person's device",
    () =>
      Effect.gen(function* () {
        const fetch = okFetch();
        const batch = createPostHogBatch({
          fetch,
          geoip: true,
          lib: "teak-extension",
          token: "phc",
        });
        batch.capture({ distinctId: "user_1", event: "extension_card_saved" });
        batch.captureException(new Error("boom"), { distinctId: "user_1" });
        yield* batch.flush;
        for (const event of sentBody(fetch).batch) {
          expect(event.properties).not.toHaveProperty("$geoip_disable");
        }
      })
  );

  it.live("scrubs event properties but keeps person properties", () =>
    Effect.gen(function* () {
      const fetch = okFetch();
      const batch = createPostHogBatch({ fetch, lib: "test", token: "phc" });
      batch.capture({
        distinctId: "user_1",
        event: "signed_in",
        properties: { note: "contact owner@example.com", token: "secret" },
        set: { email: "owner@example.com" },
      });
      yield* batch.flush;

      const [event] = sentBody(fetch).batch;
      expect(event.properties.note).not.toContain("owner@example.com");
      expect(event.properties.token).toBe("[REDACTED]");
      expect(event.properties.$set.email).toBe("owner@example.com");
    })
  );

  it.live("never throws when the network fails or hangs", () =>
    Effect.gen(function* () {
      const failing = createPostHogBatch({
        fetch: asFetch(mock(() => Promise.reject(new Error("offline")))),
        lib: "test",
        token: "phc",
      });
      failing.capture({ event: "signed_in" });
      expect(yield* failing.flush).toBe(false);

      const hanging = createPostHogBatch({
        fetch: asFetch(
          mock(
            (_url: string | URL | Request, init?: RequestInit) =>
              new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener("abort", () =>
                  reject(new Error("aborted"))
                );
              })
          )
        ),
        lib: "test",
        timeoutMs: 10,
        token: "phc",
      });
      hanging.capture({ event: "signed_in" });
      expect(yield* hanging.flush).toBe(false);
    })
  );
});

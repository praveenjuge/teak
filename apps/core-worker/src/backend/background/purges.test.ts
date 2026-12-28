import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../../test/effects";
import { analyticsPersonDeletion } from "./purges";

const ENV = {
  POSTHOG_PERSON_DELETION_API_KEY: " phx_key ",
  POSTHOG_PROJECT_ID: "12345",
  POSTHOG_PROJECT_TOKEN: "phc_token",
} as never;

const row = { params: { distinctId: "user_1" } } as never;

const posthog = (answer: () => Response) => {
  const requests: { body: unknown; init: RequestInit; url: string }[] = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        requests.push({
          body: yield* Effect.promise(() => request.json()),
          init: { ...init, headers: Object.fromEntries(request.headers) },
          url: request.url,
        });
        return answer();
      })
    )) as typeof fetch;
  return { fetcher, requests };
};

describe("deleteAnalyticsPerson", () => {
  it.live("deletes the person, events and recordings with the key", () =>
    Effect.gen(function* () {
      const { fetcher, requests } = posthog(() =>
        Response.json({ deletion_errors: [{ step: "log_activity" }] })
      );
      yield* analyticsPersonDeletion(ENV, row, fetcher);
      expect(requests).toHaveLength(1);
      const [sent] = requests;
      expect(sent?.url).toEndWith("/api/projects/12345/persons/bulk_delete/");
      expect(sent?.init.method).toBe("POST");
      expect(sent?.init.redirect).toBe("manual");
      expect(new Headers(sent?.init.headers).get("authorization")).toBe(
        "Bearer phx_key"
      );
      expect(sent?.body).toEqual({
        delete_events: true,
        delete_recordings: true,
        distinct_ids: ["user_1"],
      });
    })
  );

  it.live("a refused or partial deletion fails, so the outbox retries", () =>
    Effect.gen(function* () {
      expect(
        yield* failureText(
          analyticsPersonDeletion(
            ENV,
            row,
            posthog(() => new Response("no", { status: 403 })).fetcher
          )
        )
      ).toContain("deletion_posthog_failed:status_403");
      expect(
        yield* failureText(
          analyticsPersonDeletion(
            ENV,
            row,
            posthog(() =>
              Response.json({ deletion_errors: [{ step: "persons" }] })
            ).fetcher
          )
        )
      ).toContain("deletion_posthog_failed:incomplete");
      expect(
        yield* failureText(
          analyticsPersonDeletion(
            ENV,
            row,
            posthog(() => new Response("not json")).fetcher
          )
        )
      ).toContain("deletion_posthog_failed:invalid_response");
    })
  );

  it.live("does nothing where analytics aren't captured", () =>
    Effect.gen(function* () {
      const { fetcher, requests } = posthog(() => Response.json({}));
      yield* analyticsPersonDeletion(
        { ...(ENV as object), POSTHOG_PROJECT_TOKEN: "" } as never,
        row,
        fetcher
      );
      expect(requests).toEqual([]);
    })
  );
});

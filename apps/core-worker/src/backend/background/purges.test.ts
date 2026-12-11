import { describe, expect, test } from "bun:test";
import { deleteAnalyticsPerson } from "./purges";

const ENV = {
  POSTHOG_PERSON_DELETION_API_KEY: " phx_key ",
  POSTHOG_PROJECT_ID: "12345",
  POSTHOG_PROJECT_TOKEN: "phc_token",
} as never;

const row = { params: { distinctId: "user_1" } } as never;

const posthog = (answer: () => Response) => {
  const requests: { body: unknown; init: RequestInit; url: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push({
      body: await request.json(),
      init: { ...init, headers: Object.fromEntries(request.headers) },
      url: request.url,
    });
    return answer();
  }) as typeof fetch;
  return { fetcher, requests };
};

describe("deleteAnalyticsPerson", () => {
  test("deletes the person, events and recordings with the key", async () => {
    const { fetcher, requests } = posthog(() =>
      Response.json({ deletion_errors: [{ step: "log_activity" }] })
    );
    await deleteAnalyticsPerson(ENV, row, fetcher);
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
  });

  test("a refused or partial deletion fails, so the outbox retries", async () => {
    await expect(
      deleteAnalyticsPerson(
        ENV,
        row,
        posthog(() => new Response("no", { status: 403 })).fetcher
      )
    ).rejects.toThrow("deletion_posthog_failed:status_403");
    await expect(
      deleteAnalyticsPerson(
        ENV,
        row,
        posthog(() => Response.json({ deletion_errors: [{ step: "persons" }] }))
          .fetcher
      )
    ).rejects.toThrow("deletion_posthog_failed:incomplete");
    await expect(
      deleteAnalyticsPerson(
        ENV,
        row,
        posthog(() => new Response("not json")).fetcher
      )
    ).rejects.toThrow("deletion_posthog_failed:invalid_response");
  });

  test("does nothing where analytics aren't captured", async () => {
    const { fetcher, requests } = posthog(() => Response.json({}));
    await deleteAnalyticsPerson(
      { ...(ENV as object), POSTHOG_PROJECT_TOKEN: "" } as never,
      row,
      fetcher
    );
    expect(requests).toEqual([]);
  });
});

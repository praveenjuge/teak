import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { USER_ID } from "../test/authKit";
import {
  authorizedAppFor,
  deleteAuthorizedApp,
  deleteWorkosUser,
  revokeWorkosSession,
  workosEvents,
  workosSessions,
} from "./client";

// Teak's own client for the WorkOS Management API: what each call sends, and
// which answers it refuses.

const KEY = "sk_test_workos";
const env = { WORKOS_API_KEY: KEY };
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Sent {
  body: string;
  headers: Headers;
  method: string;
  redirect: string | undefined;
  url: string;
}

const fakeWorkos = (...answers: Response[]) => {
  const sent: Sent[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        sent.push({
          body: yield* Effect.promise(() => request.text()),
          headers: request.headers,
          method: request.method,
          redirect: init?.redirect,
          url: request.url,
        });
        return (
          answers[sent.length - 1] ??
          new Response("unexpected", { status: 500 })
        );
      })
    )) as typeof fetch;
  return sent;
};

const session = (fields: Record<string, unknown> = {}) => ({
  object: "session",
  id: "session_01A",
  user_id: USER_ID,
  status: "active",
  user_agent: null,
  created_at: "2026-12-01T00:00:00.000Z",
  updated_at: "2026-12-02T00:00:00.000Z",
  expires_at: "2099-01-01T00:00:00.000Z",
  ...fields,
});

const page = (data: unknown[], after?: string | null) =>
  Response.json({ object: "list", data, list_metadata: { after } });

const app = (clientId: string, id: string) => ({
  id: `authorized_${id}`,
  application: { client_id: clientId, id },
});

describe("workosSessions", () => {
  it.live("asks for one page, newest first, with the key", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(page([session()], "01NEXT"));
      expect(
        yield* workosSessions(env, USER_ID, { after: "01PREV", limit: 20 })
      ).toEqual({
        after: "01NEXT",
        sessions: [
          {
            id: "session_01A",
            status: "active",
            userAgent: null,
            createdAt: Date.parse("2026-12-01T00:00:00.000Z"),
            updatedAt: Date.parse("2026-12-02T00:00:00.000Z"),
            expiresAt: Date.parse("2099-01-01T00:00:00.000Z"),
          },
        ],
      });
      const [request] = sent;
      expect(request?.method).toBe("GET");
      expect(request?.url).toBe(
        `https://api.workos.com/user_management/users/${USER_ID}/sessions?limit=20&after=01PREV&order=desc`
      );
      expect(request?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect(request?.headers.get("traceparent")).toBeNull();
    })
  );

  it.live("leaves the cursor out of the first page's request", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(page([], null));
      expect(yield* workosSessions(env, USER_ID, { limit: 5 })).toEqual({
        after: null,
        sessions: [],
      });
      expect(new URL(sent[0]?.url ?? "").search).toBe("?limit=5&order=desc");
    })
  );

  const refused: [string, () => Response][] = [
    ["someone else's session", () => page([session({ user_id: "user_01B" })])],
    ["an ID that isn't a session's", () => page([session({ id: "../x" })])],
    ["a date it can't read", () => page([session({ expires_at: "soon" })])],
    ["more than it asked for", () => page([session(), session()])],
    ["the cursor it sent", () => page([session()], "01SAME")],
    ["an answer that isn't a list", () => Response.json({ data: null })],
    ["an answer that isn't JSON", () => new Response("<html>")],
  ];
  for (const [name, answer] of refused) {
    it.live(`refuses ${name}`, () =>
      Effect.gen(function* () {
        fakeWorkos(answer());
        const failure = yield* Effect.flip(
          workosSessions(env, USER_ID, { after: "01SAME", limit: 1 })
        );
        expect(failure._tag).toBe("WorkosCallFailed");
        expect(failure.message).toEndWith("_invalid");
      })
    );
  }
});

describe("a call that fails", () => {
  it.live("names the status and request, never the key", () =>
    Effect.gen(function* () {
      fakeWorkos(
        new Response("{}", {
          headers: { "X-Request-ID": "req_1" },
          status: 422,
        })
      );
      const failure = yield* Effect.flip(deleteWorkosUser(env, USER_ID));
      expect(failure).toMatchObject({
        message: "workos_status_422 (req_1)",
        status: 422,
      });
      expect(Bun.inspect(failure)).not.toContain(KEY);
    })
  );

  it.live("doesn't follow a redirect with the key", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(Response.redirect("https://evil.example/", 307));
      const failure = yield* Effect.flip(deleteWorkosUser(env, USER_ID));
      expect(failure.status).toBe(307);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.redirect).toBe("manual");
    })
  );

  it.live(
    "sends nothing without a key, or to an origin that isn't WorkOS",
    () =>
      Effect.gen(function* () {
        const sent = fakeWorkos();
        expect(
          (yield* Effect.flip(deleteWorkosUser({}, USER_ID))).message
        ).toBe("workos_api_key_missing");
        expect(
          (yield* Effect.flip(
            deleteWorkosUser(
              { ...env, WORKOS_API_BASE_URL: "https://evil.example" },
              USER_ID
            )
          )).message
        ).toBe("workos_api_base_invalid");
        expect(sent).toEqual([]);
      })
  );
});

describe("removing", () => {
  it.live("revokes a session, deletes a user and an app's authorization", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(
        new Response(null, { status: 200 }),
        new Response(null, { status: 202 }),
        new Response(null, { status: 204 })
      );
      const local = { ...env, WORKOS_API_BASE_URL: "http://localhost:4100" };
      yield* revokeWorkosSession(local, "session_01A");
      yield* deleteWorkosUser(local, USER_ID);
      yield* deleteAuthorizedApp(local, USER_ID, "../other?x=1");
      expect(sent.map(({ body, method, url }) => [method, url, body])).toEqual([
        [
          "POST",
          "http://localhost:4100/user_management/sessions/revoke",
          '{"session_id":"session_01A"}',
        ],
        [
          "DELETE",
          `http://localhost:4100/user_management/users/${USER_ID}`,
          "",
        ],
        [
          "DELETE",
          `http://localhost:4100/user_management/users/${USER_ID}/authorized_applications/..%2Fother%3Fx%3D1`,
          "",
        ],
      ]);
      expect(sent[0]?.headers.get("content-type")).toContain(
        "application/json"
      );
    })
  );

  it.live("counts what WorkOS no longer has as done", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(
        Response.json({ code: "entity_not_found" }, { status: 404 })
      );
      yield* revokeWorkosSession(env, "session_01A");
      expect(sent).toHaveLength(1);
    })
  );
});

describe("authorizedAppFor", () => {
  it.live("reads every page for the client's app", () =>
    Effect.gen(function* () {
      const sent = fakeWorkos(
        page([app("client_other", "app_1")], "cursor_1"),
        page([app("client_mine", "app_2")], null)
      );
      expect(yield* authorizedAppFor(env, USER_ID, "client_mine")).toBe(
        "app_2"
      );
      expect(sent.map(({ url }) => new URL(url).search)).toEqual([
        "?limit=100",
        "?after=cursor_1&limit=100",
      ]);
    })
  );

  it.live("answers nothing when the user authorized no such app", () =>
    Effect.gen(function* () {
      fakeWorkos(page([], null));
      expect(
        yield* authorizedAppFor(env, USER_ID, "client_mine")
      ).toBeUndefined();
    })
  );

  it.live("refuses two apps for one client", () =>
    Effect.gen(function* () {
      fakeWorkos(page([app("client_mine", "a"), app("client_mine", "b")]));
      expect(
        (yield* Effect.flip(authorizedAppFor(env, USER_ID, "client_mine")))
          .message
      ).toBe("workos_authorized_apps_ambiguous");
    })
  );
});

describe("workosEvents", () => {
  it.live("asks for the events in a range and passes them on as sent", () =>
    Effect.gen(function* () {
      const events = [{ id: "event_1", anything: true }, null];
      const sent = fakeWorkos(page(events, "event_1"));
      const answer = yield* workosEvents(env, {
        events: "authentication.oauth_failed,authentication.sso_failed",
        limit: 100,
        range_end: "2026-12-01T01:00:00.000Z",
        range_start: "2026-12-01T00:00:00.000Z",
      });
      expect(answer).toEqual({
        data: events,
        list_metadata: { after: "event_1" },
      });
      const url = new URL(sent[0]?.url ?? "");
      expect(url.pathname).toBe("/events");
      expect(Object.fromEntries(url.searchParams)).toEqual({
        events: "authentication.oauth_failed,authentication.sso_failed",
        limit: "100",
        range_end: "2026-12-01T01:00:00.000Z",
        range_start: "2026-12-01T00:00:00.000Z",
      });
    })
  );
});

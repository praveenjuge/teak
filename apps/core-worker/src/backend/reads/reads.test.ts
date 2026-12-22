import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/publicApiHeaders";
import { Effect } from "effect";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { createApp } from "../app";
import type { Env } from "../env";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import { doc, type Scenario, scenario, userDoc } from "../test/vaultScenario";
import { type ReadCall, serveRead } from "./serve";

// The read routes through the whole app: the AuthKit session picks the
// caller's vault and the app API query runs there.
// src/backend/writes/routes.test.ts has the writes.

const authKit = await Effect.runPromise(fakeAuthKit());
let world: Scenario;
const vaults: string[] = [];
const [olderCard, newerCard] = [
  doc("cards", {
    content: "Older note",
    type: "text",
    savedAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
  }),
  doc("cards", {
    content: "Newer note",
    type: "text",
    savedAt: 2000,
    createdAt: 2000,
    updatedAt: 2000,
    tags: ["reading"],
  }),
];

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      yield* world.put("cards", [olderCard, newerCard]);
    })
  )
);

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: (name: string) => {
        vaults.push(name);
        return {
          serveRead: (call: ReadCall) =>
            serveRead(world.stores, world.env, call),
        };
      },
    },
    ...extra,
  }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

const appCall = Effect.fnUntraced(function* (
  path: string,
  body: unknown,
  { token }: { token?: string } = {}
) {
  const request = new Request(`https://teak-api.test${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token ?? (yield* Effect.promise(() => authKit.sign()))}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return yield* Effect.promise(() => app.fetch(request, env()));
});

describe("POST /app/<query>", () => {
  it.live("refuses arguments that don't match the function's", () =>
    Effect.gen(function* () {
      const response = yield* appCall("/app/cards/getCard", {});
      expect(response.status).toBe(400);
      const body = (yield* Effect.promise(() => response.json())) as {
        code: string;
        error: string;
      };
      expect(body.code).toBe("INVALID_INPUT");
      expect(body.error.split("\n")[0]).toBe(
        "ArgumentValidationError: Object is missing the required field `id`. Consider wrapping the field validator in `v.optional(...)` if this is expected."
      );
    })
  );

  it.live("refuses an ID that isn't shaped as a document ID", () =>
    Effect.gen(function* () {
      for (const id of ["", "not a card", "K".repeat(32)]) {
        const response = yield* appCall("/app/cards/getCard", { id });
        expect(response.status).toBe(400);
        const body = (yield* Effect.promise(() => response.json())) as {
          code: string;
          error: string;
        };
        expect(body.code).toBe("INVALID_INPUT");
        expect(body.error.split("\n")[0]).toBe(
          "ArgumentValidationError: Value does not match validator."
        );
      }
      const found = yield* appCall("/app/cards/getCard", { id: newerCard._id });
      expect(found.status).toBe(200);
    })
  );

  it.live("names an extra field, and a bad field before an extra one", () =>
    Effect.gen(function* () {
      const errorFor = Effect.fnUntraced(function* (args: unknown) {
        return (
          (yield* Effect.flatMap(
            appCall("/app/cards/getCard", args),
            (response) => Effect.promise(() => response.json())
          )) as {
            error: string;
          }
        ).error;
      });
      expect(yield* errorFor({ id: newerCard._id, extra: 1 })).toBe(
        "ArgumentValidationError: Object contains extra field `extra` that is not in the validator.\n\nPath: ."
      );
      expect(yield* errorFor({ id: 5, extra: 1 })).toBe(
        "ArgumentValidationError: Value does not match validator.\n\nPath: .id"
      );
    })
  );

  it.live("answers a CORS preflight as the app API does", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.request("/app/cards/getCards", { method: "OPTIONS" }, env())
      );
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-methods")).toBe(
        "POST, OPTIONS"
      );
    })
  );

  it.live("reads as no one for a session with no Teak user", () =>
    Effect.gen(function* () {
      vaults.length = 0;
      const token = yield* Effect.promise(() =>
        authKit.sign({ sub: "user_01NOBODYHERE" })
      );
      const response = yield* appCall(
        "/app/folders/listFolders",
        {},
        { token }
      );
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual([]);
      expect(vaults).toEqual(["__no_user__"]);
    })
  );

  it.live("reads as no one when signed out", () =>
    Effect.gen(function* () {
      for (const headers of [{}, { Authorization: "Bearer not-a-token" }]) {
        const signedOut = yield* Effect.promise(() =>
          app.request(
            "/app/folders/listFolders",
            { method: "POST", body: "{}", headers },
            env()
          )
        );
        expect(signedOut.status).toBe(200);
        expect(yield* Effect.promise(() => signedOut.json())).toEqual([]);
      }
    })
  );
});

describe("GET /openapi.json", () => {
  const servers = Effect.fnUntraced(function* (origin: string) {
    const response = yield* Effect.promise(() =>
      app.request(`${origin}/openapi.json`, {}, env())
    );
    expect(response.status).toBe(200);
    return (
      (yield* Effect.promise(() => response.json())) as {
        servers: { url: string }[];
      }
    ).servers
      .map((server) => server.url)
      .join(" ");
  });

  it.live("names the origin it was asked on", () =>
    Effect.gen(function* () {
      expect(yield* servers("http://localhost:7124")).toBe(
        "https://teakvault.com/api https://api.teakvault.com http://localhost:7124"
      );
    })
  );

  it.live("leaves out the backend's internal origin", () =>
    Effect.gen(function* () {
      expect(yield* servers(IN_WORKER_BACKEND_ORIGIN)).toBe(
        "https://teakvault.com/api https://api.teakvault.com"
      );
    })
  );
});

describe("GET /v1/<read>", () => {
  it.live("refuses a call without credentials", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.request("/v1/cards", {}, env())
      );
      expect(response.status).toBe(401);
    })
  );

  it.live("answers a CORS preflight as the public API does", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.request("/v1/cards", { method: "OPTIONS" }, env())
      );
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-methods")).toBe(
        PUBLIC_API_CORS_HEADERS["Access-Control-Allow-Methods"]
      );
      expect(response.headers.get("x-request-id")).toBeTruthy();
    })
  );
});

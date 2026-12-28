import { PUBLIC_API_CORS_HEADERS } from "@teak/shared/service/publicApiHeaders";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { IN_WORKER_BACKEND_ORIGIN } from "../../edge/apiProxy";
import { createApp } from "../app";
import type { Env } from "../env";
import { authKit, CLIENT_ID } from "../test/authKit";

// The read routes that never reach a vault.
// src/backend/writes/routes.test.ts has the ones that do.

const env = () => ({ WORKOS_CLIENT_ID: CLIENT_ID }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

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

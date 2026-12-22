import { test } from "bun:test";
import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { createApp } from "./app";
import type { Env } from "./env";
import { fakeBucket } from "./test/bucket";
import { fakeD1, migratedGlobalDb } from "./test/storage";

const TOKEN = "admin-token-for-tests";

const globalDb = migratedGlobalDb();
const app = createApp();

const listBackups = (
  userId: string,
  env: Partial<Env>,
  token: string | null = TOKEN
) =>
  Effect.promise(() =>
    app.request(
      `/internal/accounts/${userId}/backups`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
      {
        WORKOS_CLIENT_ID: "client",
        GLOBAL_DB: fakeD1(globalDb),
        VAULT_BACKUPS: fakeBucket().bucket,
        ...env,
      } as Env
    )
  );

describe("the /internal routes", () => {
  it.live("answer the admin token", () =>
    Effect.gen(function* () {
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      const response = yield* listBackups("teak_owner", {
        TEAK_API_ADMIN_TOKEN: TOKEN,
      });
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({
        backups: [],
      });
    })
  );

  it.live("don't exist where no admin token is set", () =>
    Effect.gen(function* () {
      const response = yield* listBackups("teak_owner", {});
      expect(response.status).toBe(404);
    })
  );

  test.each([
    ["no token", null],
    ["another token", "not-the-token"],
  ])("refuse %s", (_, token) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const response = yield* listBackups(
          "teak_owner",
          { TEAK_API_ADMIN_TOKEN: TOKEN },
          token
        );
        expect(response.status).toBe(401);
      })
    )
  );

  test.each(["__healthz__", "user%20one", "a".repeat(129)])(
    "refuse %s as a user ID",
    (userId) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const response = yield* listBackups(userId, {
            TEAK_API_ADMIN_TOKEN: TOKEN,
          });
          expect(response.status).toBe(400);
        })
      )
  );
});

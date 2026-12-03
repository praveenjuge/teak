import { describe, expect, test } from "bun:test";
import { createApp } from "./app";
import type { CopyReport } from "./copy/copyAccount";
import type { Env } from "./env";
import { fakeD1, migratedGlobalDb } from "./test/storage";

const TOKEN = "admin-token-for-tests";
const SOURCE = {
  CONVEX_SITE_URL: "https://copy-test.convex.site",
  WORKFLOW_RPC_SECRET: "rpc-secret",
};

const copies: { siteUrl: string; userId: string }[] = [];
const globalDb = migratedGlobalDb();
const report = (userId: string): CopyReport => ({
  userId,
  ok: true,
  searchIndexes: null,
  tables: [],
  startedAt: 1,
  finishedAt: 2,
});
const app = createApp({
  runCopy: (_env, source, userId) => {
    copies.push({ siteUrl: source.siteUrl, userId });
    return Promise.resolve(report(userId));
  },
});

const copy = (
  userId: string,
  env: Partial<Env>,
  token: string | null = TOKEN
) =>
  app.request(
    `/internal/accounts/${userId}/copy`,
    {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    },
    { WORKOS_CLIENT_ID: "client", GLOBAL_DB: fakeD1(globalDb), ...env } as Env
  );

describe("POST /internal/accounts/:userId/copy", () => {
  test("runs the copy for the admin token and answers its report", async () => {
    copies.length = 0;
    const response = await copy("teak_owner", {
      ...SOURCE,
      // nosemgrep: codacy.yaml.security.hard-coded-tokens
      TEAK_API_ADMIN_TOKEN: TOKEN,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(report("teak_owner"));
    expect(copies).toEqual([
      { siteUrl: SOURCE.CONVEX_SITE_URL, userId: "teak_owner" },
    ]);
    // Shadow reads compare against the copy from its start on.
    expect(
      globalDb
        .query(
          "SELECT copy_ok, copy_error, copy_finished_at >= copy_started_at AS finished FROM shadow_accounts WHERE teak_user_id = 'teak_owner'"
        )
        .get()
    ).toEqual({ copy_ok: 1, copy_error: null, finished: 1 });
  });

  test("doesn't exist where no admin token is set", async () => {
    const response = await copy("teak_owner", SOURCE);
    expect(response.status).toBe(404);
  });

  test.each([
    ["no token", null],
    ["another token", "not-the-token"],
  ])("refuses %s", async (_, token) => {
    const response = await copy(
      "teak_owner",
      { ...SOURCE, TEAK_API_ADMIN_TOKEN: TOKEN },
      token
    );
    expect(response.status).toBe(401);
  });

  test.each(["__healthz__", "user%20one", "a".repeat(129)])(
    "refuses %s as a user ID",
    async (userId) => {
      const response = await copy(userId, {
        ...SOURCE,
        TEAK_API_ADMIN_TOKEN: TOKEN,
      });
      expect(response.status).toBe(400);
    }
  );

  test("answers 503 without a Convex deployment to read", async () => {
    const response = await copy("teak_owner", { TEAK_API_ADMIN_TOKEN: TOKEN });
    expect(response.status).toBe(503);
  });
});

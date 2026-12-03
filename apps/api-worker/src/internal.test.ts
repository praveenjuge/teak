import { describe, expect, test } from "bun:test";
import { createApp } from "./app";
import type { CopyReport } from "./copy/copyAccount";
import type { Env } from "./env";
import { type ReadCall, serveRead } from "./reads/serve";
import { fakeD1, migratedGlobalDb } from "./test/storage";
import { doc, scenario, TEAK_USER } from "./test/vaultScenario";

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

describe("the shadow routes", () => {
  const admin = { Authorization: `Bearer ${TOKEN}` };
  const shadowEnv = async () => {
    const world = await scenario();
    await world.put("cards", [
      doc("cards", {
        userId: TEAK_USER,
        content: "Shadowed note",
        type: "text",
        savedAt: 1000,
        createdAt: 1000,
        updatedAt: 1000,
      }),
    ]);
    await world.d1
      .prepare(
        "INSERT INTO shadow_accounts (teak_user_id, copy_started_at, copy_finished_at, copy_ok) VALUES (?, 1, 2, 1)"
      )
      .bind(TEAK_USER)
      .run();
    const env = {
      ...world.env,
      GLOBAL_DB: world.d1,
      TEAK_API_ADMIN_TOKEN: TOKEN,
      USER_VAULT: {
        getByName: () => ({
          serveRead: (call: ReadCall) =>
            serveRead(world.stores, world.env, call),
        }),
      },
    } as unknown as Env;
    return { env, world };
  };
  const input = (convexBody: unknown) => ({
    at: 10,
    authorization: null,
    body: null,
    convex: { status: 200, body: JSON.stringify(convexBody) },
    method: "GET",
    path: "/v1/folders",
    search: "",
    teakUserId: TEAK_USER,
  });

  test("runs a read as the account and records how it compares", async () => {
    const { env } = await shadowEnv();
    const post = (body: unknown) =>
      app.request(
        "/internal/shadow/reads",
        { method: "POST", headers: admin, body: JSON.stringify(body) },
        env
      );
    const match = await post(input({ items: [] }));
    expect(match.status).toBe(200);
    expect(((await match.json()) as { outcome: string }).outcome).toBe("match");
    const differs = await post(input({ items: [{ id: "elsewhere" }] }));
    expect(((await differs.json()) as { outcome: string }).outcome).toBe(
      "differs"
    );
    const summary = await app.request(
      "/internal/shadow/summary?since=0",
      { headers: admin },
      env
    );
    const found = (await summary.json()) as {
      latest: { route: string }[];
      outcomes: Record<string, number>;
    };
    expect(found.outcomes).toEqual({ differs: 1, match: 1 });
    expect(found.latest.map((row) => row.route)).toEqual(["listFolders"]);
  });

  test("refuses a body that isn't a whole shadow read, or a read it doesn't shadow", async () => {
    const { env } = await shadowEnv();
    const post = (body: unknown) =>
      app.request(
        "/internal/shadow/reads",
        { method: "POST", headers: admin, body: JSON.stringify(body) },
        env
      );
    expect((await post({ teakUserId: TEAK_USER })).status).toBe(400);
    // An answer too large to hand over comes without its body: skipped.
    const tooLarge = await post({
      ...input({}),
      convex: { status: 200, body: null },
    });
    expect(tooLarge.status).toBe(200);
    expect(((await tooLarge.json()) as { outcome: string }).outcome).toBe(
      "skipped"
    );
    expect(
      (await post({ ...input({}), method: "POST", path: "/v1/cards" })).status
    ).toBe(400);
  });
});

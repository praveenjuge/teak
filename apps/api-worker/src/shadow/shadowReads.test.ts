import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { CopyRefusedError } from "../copy/copyAccount";
import { copyRefusal } from "../copy/run";
import type { Env } from "../env";
import { registerAccount, setAccountBackend } from "../router/accounts";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import {
  CopyRunningError,
  copyAndRecord,
  copyDue,
  refreshShadowCopies,
  SHADOW_COPY_TIMEOUT_MS,
  SHADOW_FAILED_RETRY_MS,
  SHADOW_MAX_COPY_AGE_MS,
  SHADOW_QUIET_MS,
  SHADOW_RETENTION_MS,
} from "./freshness";
import {
  isCopyBehind,
  noteShadowWrite,
  readRoute,
  runShadowRead,
  type ShadowReadInput,
} from "./shadowReads";

// Shadow reads on teak-api's side: which reads it compares, how it tells a
// fault from a copy that is behind, what it records, and when it copies
// the account again.

const USER = "teak_shadowed";

const setup = () => {
  const sqlite: Database = migratedGlobalDb();
  const db = fakeD1(sqlite);
  const rows = () =>
    sqlite
      .query(
        "SELECT route, outcome, reason, differences FROM shadow_reads ORDER BY id"
      )
      .all() as {
      differences: string | null;
      outcome: string;
      reason: string | null;
      route: string;
    }[];
  const setCopy = (started: number, finished: number | null, ok = true) =>
    sqlite
      .query(
        "INSERT INTO shadow_accounts (teak_user_id, copy_started_at, copy_finished_at, copy_ok) VALUES (?, ?, ?, ?) ON CONFLICT (teak_user_id) DO UPDATE SET copy_started_at = excluded.copy_started_at, copy_finished_at = excluded.copy_finished_at, copy_ok = excluded.copy_ok"
      )
      .run(USER, started, finished, ok ? 1 : 0);
  return { db, rows, setCopy, sqlite };
};

const read = (overrides: Partial<ShadowReadInput> = {}): ShadowReadInput => ({
  at: 2000,
  authorization: "Bearer token",
  body: "{}",
  convex: { status: 200, body: JSON.stringify([{ _id: "a", title: "One" }]) },
  method: "POST",
  path: "/app/cards/getCards",
  search: "",
  teakUserId: USER,
  ...overrides,
});

const answer =
  (body: unknown, status = 200) =>
  async () =>
    Response.json(body, { status });

describe("which reads are compared", () => {
  test("an app query by its function name", () => {
    expect(readRoute(read())).toEqual({
      convexCursor: false,
      name: "cards:getCards",
      ranked: false,
    });
  });

  test("search ranks, and a Convex cursor can't be repeated", () => {
    expect(
      readRoute(
        read({
          path: "/app/cards/searchCardsPaginated",
          body: JSON.stringify({
            paginationOpts: { numItems: 20, cursor: "c" },
          }),
        })
      )
    ).toEqual({
      convexCursor: true,
      name: "cards:searchCardsPaginated",
      ranked: true,
    });
  });

  test("a /v1 read by its operation, ranked when it searches", () => {
    expect(
      readRoute(
        read({
          method: "GET",
          path: "/v1/cards",
          search: "?q=bread",
          body: null,
        })
      )
    ).toEqual({ convexCursor: false, name: "listCards", ranked: true });
    expect(
      readRoute(
        read({
          method: "GET",
          path: "/v1/cards",
          search: "?cursor=x",
          body: null,
        })
      )?.convexCursor
    ).toBe(true);
  });
});

describe("reads that aren't compared", () => {
  test("app mutations and /v1 writes", () => {
    expect(readRoute(read({ path: "/app/cards/createCard" }))).toBeNull();
    expect(
      readRoute(read({ method: "POST", path: "/v1/cards", body: "{}" }))
    ).toBeNull();
  });
});

describe("isCopyBehind", () => {
  const state = {
    copyStartedAt: 1000,
    copyFinishedAt: 1500,
    copyOk: true,
    lastWriteAt: null,
  };
  test("is current once a copy finished and nothing was written since", () => {
    expect(isCopyBehind(state, 2000)).toBe(false);
  });
  test("is behind after a write since the copy started", () => {
    expect(isCopyBehind({ ...state, lastWriteAt: 1200 }, 2000)).toBe(true);
  });
  test("is behind after a copy that failed or found tables unequal", () => {
    expect(isCopyBehind({ ...state, copyOk: false }, 2000)).toBe(true);
  });
  test("is behind while a copy runs, and for answers older than the copy", () => {
    expect(isCopyBehind({ ...state, copyFinishedAt: null }, 2000)).toBe(true);
    expect(isCopyBehind(state, 900)).toBe(true);
  });
  test("is behind once the copy is older than the daily refresh keeps it", () => {
    expect(isCopyBehind(state, 1000 + SHADOW_MAX_COPY_AGE_MS - 1)).toBe(false);
    expect(isCopyBehind(state, 1000 + SHADOW_MAX_COPY_AGE_MS)).toBe(true);
  });
});

describe("runShadowRead", () => {
  test("records a match", async () => {
    const { db, rows, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      answer([{ _id: "a", title: "One" }]),
      read()
    );
    expect(result?.outcome).toBe("match");
    expect(rows()).toEqual([
      {
        route: "cards:getCards",
        outcome: "match",
        reason: null,
        differences: null,
      },
    ]);
  });

  test("records a difference with its path", async () => {
    const { db, rows, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      answer([{ _id: "a", title: "Two" }]),
      read()
    );
    expect(result?.outcome).toBe("differs");
    expect(JSON.parse(rows()[0]?.differences ?? "null")).toEqual({
      items: [{ path: "[0].title", convex: '"One"', teakApi: '"Two"' }],
      truncated: false,
    });
  });

  test("calls a difference stale when the last copy failed", async () => {
    const { db, setCopy } = setup();
    setCopy(1000, 1500, false);
    const result = await runShadowRead({ GLOBAL_DB: db }, answer([]), read());
    expect(result?.outcome).toBe("stale");
  });

  test("calls a difference stale when the account wrote after the copy", async () => {
    const { db, setCopy } = setup();
    setCopy(1000, 1500);
    await noteShadowWrite(db, { at: 1800, teakUserId: USER });
    const result = await runShadowRead({ GLOBAL_DB: db }, answer([]), read());
    expect(result?.outcome).toBe("stale");
  });

  test("skips reads it can't repeat, and an account with no copy", async () => {
    const { db, setCopy } = setup();
    const ran: string[] = [];
    const runRead = (request: Request) => {
      ran.push(request.url);
      return Promise.resolve(Response.json([]));
    };
    expect(
      (await runShadowRead({ GLOBAL_DB: db }, runRead, read()))?.reason
    ).toBe("the account has no copy yet");
    setCopy(1000, 1500);
    expect(
      (
        await runShadowRead(
          { GLOBAL_DB: db },
          runRead,
          read({
            path: "/app/cards/searchCardsPaginated",
            body: JSON.stringify({
              paginationOpts: { numItems: 5, cursor: "c" },
            }),
          })
        )
      )?.reason
    ).toBe("Convex's cursor");
    expect(ran).toEqual([]);
  });

  test("records nothing for an app read whose token teak-api refuses", async () => {
    const { db, rows, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      answer({ code: "UNAUTHENTICATED" }, 401),
      read()
    );
    expect(result?.reason).toBe("teak-api refused the token");
    expect(rows()).toEqual([]);
  });

  test("calls a difference stale when a racing write lands during the read", async () => {
    const { db, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      async () => {
        await noteShadowWrite(db, { at: 2100, teakUserId: USER });
        return Response.json([]);
      },
      read()
    );
    expect(result?.outcome).toBe("stale");
  });

  test("skips a read Convex refused for its rate limit", async () => {
    const { db, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      answer([]),
      read({ convex: { status: 429, body: '{"code":"RATE_LIMITED"}' } })
    );
    expect(result?.reason).toBe("Convex rate-limited the read");
  });

  test("records teak-api's own failure as an error", async () => {
    const { db, rows, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      () => Promise.reject(new Error("vault unreachable")),
      read()
    );
    expect(result).toEqual({
      outcome: "error",
      reason: "vault unreachable",
      route: "cards:getCards",
    });
    expect(rows()).toEqual([
      {
        route: "cards:getCards",
        outcome: "error",
        reason: "vault unreachable",
        differences: null,
      },
    ]);
  });

  test("records an answer too large to hand over as skipped", async () => {
    const { db, rows, setCopy } = setup();
    setCopy(1000, 1500);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      answer([]),
      read({ convex: { status: 200, body: null } })
    );
    expect(result?.outcome).toBe("skipped");
    expect(rows()).toEqual([
      {
        route: "cards:getCards",
        outcome: "skipped",
        reason: "Convex's answer is too large to compare",
        differences: null,
      },
    ]);
  });

  test("calls a difference stale when a copy ran at the first look, even if it ended by the second", async () => {
    const { db, sqlite, setCopy } = setup();
    setCopy(1000, null);
    const result = await runShadowRead(
      { GLOBAL_DB: db },
      () => {
        sqlite
          .query(
            "UPDATE shadow_accounts SET copy_finished_at = 2100, copy_ok = 1"
          )
          .run();
        return Promise.resolve(Response.json([]));
      },
      read()
    );
    expect(result?.outcome).toBe("stale");
  });

  test("sends the read as it came: path, query, credential and body", async () => {
    const { db, setCopy } = setup();
    setCopy(1000, 1500);
    let seen: Request | undefined;
    await runShadowRead(
      { GLOBAL_DB: db },
      (request, teakUserId) => {
        seen = request;
        expect(teakUserId).toBe(USER);
        return Promise.resolve(Response.json([{ _id: "a", title: "One" }]));
      },
      read({ body: '{"limit":5}' })
    );
    expect(seen?.method).toBe("POST");
    expect(new URL(seen?.url ?? "").pathname).toBe("/app/cards/getCards");
    expect(seen?.headers.get("authorization")).toBe("Bearer token");
    expect(await seen?.text()).toBe('{"limit":5}');

    await runShadowRead(
      { GLOBAL_DB: db },
      (request) => {
        seen = request;
        return Promise.resolve(Response.json({ items: [] }));
      },
      read({
        method: "GET",
        path: "/v1/cards",
        search: "?limit=5&type=link",
        body: null,
        convex: { status: 200, body: '{"items":[]}' },
      })
    );
    const url = new URL(seen?.url ?? "");
    expect([seen?.method, url.pathname, url.search]).toEqual([
      "GET",
      "/v1/cards",
      "?limit=5&type=link",
    ]);
  });
});

describe("keeping the copy recent", () => {
  const now = 10 * 24 * 60 * 60_000;
  const row = {
    teak_user_id: USER,
    last_activity_at: now - 60_000,
    last_write_at: null as number | null,
    copy_started_at: (now - 60 * 60_000) as number | null,
    copy_finished_at: (now - 59 * 60_000) as number | null,
    copy_ok: 1 as number | null,
  };

  test("tries a failed copy again an hour after it ended", () => {
    expect(copyDue({ ...row, copy_ok: 0 }, now)).toBe(false);
    expect(
      copyDue({ ...row, copy_ok: 0, copy_finished_at: now - 61 * 60_000 }, now)
    ).toBe(true);
  });

  test("tries a copy that never ended (it timed out) again, even after a good one", () => {
    const dead = {
      ...row,
      copy_ok: 1,
      copy_started_at: now - SHADOW_COPY_TIMEOUT_MS - 60_000,
      copy_finished_at: now - 2 * 60 * 60_000,
    };
    // Still inside the hour after it started.
    expect(copyDue(dead, now)).toBe(false);
    expect(
      copyDue(
        { ...dead, copy_started_at: now - SHADOW_FAILED_RETRY_MS - 60_000 },
        now
      )
    ).toBe(true);
  });

  test("copies an account it never copied", () => {
    expect(copyDue({ ...row, copy_started_at: null }, now)).toBe(true);
  });

  test("waits for the account to settle after a write", () => {
    expect(copyDue({ ...row, last_write_at: now - 60_000 }, now)).toBe(false);
    expect(
      copyDue({ ...row, last_write_at: now - SHADOW_QUIET_MS - 1 }, now)
    ).toBe(true);
  });

  test("copies again daily, never twice at once, and not when idle", () => {
    expect(copyDue(row, now)).toBe(false);
    expect(
      copyDue({ ...row, copy_started_at: now - 25 * 60 * 60_000 }, now)
    ).toBe(true);
    expect(
      copyDue(
        { ...row, copy_started_at: now - 60_000, copy_finished_at: null },
        now
      )
    ).toBe(false);
    expect(
      copyDue(
        {
          ...row,
          copy_started_at: null,
          last_activity_at: now - 3 * 24 * 60 * 60_000,
        },
        now
      )
    ).toBe(false);
  });

  test("records each copy's start, end and result", async () => {
    const { db, sqlite } = setup();
    await noteShadowWrite(db, { at: 1000, teakUserId: USER });
    let clock = 1000 + SHADOW_QUIET_MS + 1;
    const copied = await refreshShadowCopies(
      {
        GLOBAL_DB: db,
        CONVEX_SITE_URL: "https://example.convex.site",
        WORKFLOW_RPC_SECRET: "secret",
      } as Env,
      (_env, _source, userId) => {
        clock += 5000;
        return Promise.resolve({
          ok: true,
          searchIndexes: null,
          startedAt: 0,
          finishedAt: 0,
          tables: [],
          userId,
        });
      },
      () => clock
    );
    expect(copied).toEqual([USER]);
    expect(
      sqlite
        .query(
          "SELECT copy_started_at, copy_finished_at, copy_ok, copy_error FROM shadow_accounts"
        )
        .get()
    ).toEqual({
      copy_started_at: 1000 + SHADOW_QUIET_MS + 1,
      copy_finished_at: 1000 + SHADOW_QUIET_MS + 1 + 5000,
      copy_ok: 1,
      copy_error: null,
    });
  });

  for (const backend of ["moving", "cloudflare"] as const) {
    test(`never copies over an account that is ${backend}`, async () => {
      const { db, sqlite } = setup();
      await noteShadowWrite(db, { at: 1000, teakUserId: USER });
      await registerAccount(db, {
        backend: "convex",
        teakUserId: USER,
        workosUserId: null,
      });
      await setAccountBackend(db, USER, { from: ["convex"], to: backend });
      const env = {
        GLOBAL_DB: db,
        CONVEX_SITE_URL: "https://example.convex.site",
        WORKFLOW_RPC_SECRET: "secret",
      } as Env;
      const mustNotCopy = () => Promise.reject(new Error("must not copy"));
      const later = () => 1000 + SHADOW_QUIET_MS + 1;
      expect(await refreshShadowCopies(env, mustNotCopy, later)).toEqual([]);
      // Asked directly, the copy refuses before it takes the lease.
      await expect(
        copyAndRecord(env, source, mustNotCopy, USER, later)
      ).rejects.toBeInstanceOf(CopyRefusedError);
      expect(
        sqlite.query("SELECT copy_started_at FROM shadow_accounts").get()
      ).toEqual({ copy_started_at: null });
    });
  }

  test("a move's own copy runs while it holds the account, and no other", async () => {
    const { db } = setup();
    await registerAccount(db, {
      backend: "convex",
      teakUserId: USER,
      workosUserId: null,
    });
    await setAccountBackend(db, USER, {
      from: ["convex"],
      to: "moving",
      holder: "move-1",
    });
    expect(await copyRefusal(db, USER, "move-1")).toBeNull();
    expect(await copyRefusal(db, USER, "move-2")).toBe(
      "This account is moving to teak-api"
    );
    expect(await copyRefusal(db, USER)).toBe(
      "This account is moving to teak-api"
    );
  });

  const copyEnv = (db: D1Database) =>
    ({
      GLOBAL_DB: db,
      CONVEX_SITE_URL: "https://example.convex.site",
      WORKFLOW_RPC_SECRET: "secret",
    }) as Env;
  const source = { secret: "secret", siteUrl: "https://example.convex.site" };
  const okReport = (userId: string) => ({
    ok: true,
    searchIndexes: null,
    startedAt: 0,
    finishedAt: 0,
    tables: [],
    userId,
  });

  test("holds no successful copy on record while a copy runs", async () => {
    const { db, sqlite } = setup();
    await copyAndRecord(
      copyEnv(db),
      source,
      async (_e, _s, u) => okReport(u),
      USER,
      () => 1000
    );
    let during: unknown;
    await copyAndRecord(
      copyEnv(db),
      source,
      (_e, _s, u) => {
        during = sqlite
          .query("SELECT copy_finished_at, copy_ok FROM shadow_accounts")
          .get();
        return Promise.resolve(okReport(u));
      },
      USER,
      () => 2000
    );
    expect(during).toEqual({ copy_finished_at: null, copy_ok: null });
  });

  test("runs one copy of an account at a time", async () => {
    const { db } = setup();
    let release: () => void = () => undefined;
    const first = copyAndRecord(
      copyEnv(db),
      source,
      (_env, _source, userId) =>
        new Promise((resolve) => {
          release = () => resolve(okReport(userId));
        }),
      USER,
      () => 1000
    );
    await Bun.sleep(5);
    await expect(
      copyAndRecord(
        copyEnv(db),
        source,
        async (_e, _s, u) => okReport(u),
        USER,
        () => 2000
      )
    ).rejects.toBeInstanceOf(CopyRunningError);
    release();
    await first;
  });

  test("lets a copy past the timeout be replaced, and keeps the newer copy's state", async () => {
    const { db, sqlite } = setup();
    let releaseStale: () => void = () => undefined;
    const stale = copyAndRecord(
      copyEnv(db),
      source,
      (_env, _source, userId) =>
        new Promise((resolve) => {
          releaseStale = () => resolve({ ...okReport(userId), ok: false });
        }),
      USER,
      () => 1000
    );
    await Bun.sleep(5);
    const later = 1000 + 31 * 60_000;
    await copyAndRecord(
      copyEnv(db),
      source,
      async (_e, _s, u) => okReport(u),
      USER,
      () => later
    );
    releaseStale();
    await stale;
    expect(
      sqlite.query("SELECT copy_started_at, copy_ok FROM shadow_accounts").get()
    ).toEqual({ copy_started_at: later, copy_ok: 1 });
  });

  test("keeps shadow comparisons for 30 days", async () => {
    const { db, sqlite } = setup();
    const now = 100 * 24 * 60 * 60_000;
    for (const at of [now - SHADOW_RETENTION_MS - 1, now - 1000]) {
      sqlite
        .query(
          "INSERT INTO shadow_reads (at, teak_user_id, route, method, path, outcome, convex_status) VALUES (?, ?, 'cards:getCards', 'POST', '/app/cards/getCards', 'match', 200)"
        )
        .run(at, USER);
    }
    await refreshShadowCopies(
      copyEnv(db),
      async (_e, _s, u) => okReport(u),
      () => now
    );
    expect(
      sqlite.query("SELECT at FROM shadow_reads ORDER BY at").all()
    ).toEqual([{ at: now - 1000 }]);
  });
});

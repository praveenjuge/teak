import { describe, expect, test } from "bun:test";
import type { Digest } from "../copy/codec";
import type { CopyReport, TableReport } from "../copy/copyAccount";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import { readAccount, registerAccount, setAccountBackend } from "./accounts";
import type { ConvexMoveFacts } from "./convex";
import { type MoveDeps, moveAccount, STALE_MOVE_MS } from "./move";

// The move job, against a real D1 schema and fake Convex, copy and vault.

const USER = "teak_mover";
const digest = (hash: string): Digest => ({ count: 1, hash });

const table = (overrides: Partial<TableReport> = {}): TableReport => ({
  failed: [],
  home: "vault",
  ok: true,
  removed: 0,
  source: digest("a"),
  table: "cards",
  target: digest("a"),
  written: 0,
  ...overrides,
});

const report = (tables: TableReport[]): CopyReport => ({
  finishedAt: 2,
  ok: tables.every((t) => t.ok),
  searchIndexes: null,
  startedAt: 1,
  tables,
  userId: USER,
});

interface Fakes {
  /** Jobs the vault's copy finds running, by copy: warm-up, then held. */
  active: string[][];
  calls: string[];
  copies: CopyReport[];
  facts: ConvexMoveFacts | null;
  restartFails?: boolean;
  vaultMarked: boolean;
}

const setup = (copies: CopyReport[], facts: Partial<ConvexMoveFacts> = {}) => {
  let clock = 1_000_000;
  const db = fakeD1(migratedGlobalDb());
  const fakes: Fakes = {
    active: [],
    calls: [],
    copies: [...copies],
    facts: {
      filesKeyPrefix: "",
      moved: false,
      vectorNamespace: USER,
      workosUserId: "user_mover",
      ...facts,
    },
    vaultMarked: false,
  };
  const deps: MoveDeps = {
    convex: {
      digests: () => {
        fakes.calls.push("digests");
        return Promise.resolve(new Map([["cards", digest("a")]]));
      },
      moveFacts: () => Promise.resolve(fakes.facts),
      restartCards: (_id, cardIds) => {
        fakes.calls.push(`restartCards:${cardIds.join(",")}`);
        return Promise.resolve(cardIds.slice(0, 1));
      },
      setMoved: (_id, moved) => {
        fakes.calls.push(`setMoved:${moved}`);
        if (fakes.facts) {
          fakes.facts.moved = moved;
        }
        return Promise.resolve({ movedToCloudflareAt: moved ? 1234 : null });
      },
    },
    copy: async (_id, moveId) => {
      const row = await readAccount(db, USER);
      if (moveId === null) {
        // The warm-up pass, while Convex still serves the account.
        expect(row?.backend).toBe("convex");
        fakes.calls.push("precopy");
        return report([table({ written: 9 })]);
      }
      // Every other pass runs only while this move holds the account, with
      // Convex fenced.
      expect(row).toMatchObject({ backend: "moving", move_id: moveId });
      expect(fakes.facts?.moved).toBe(true);
      fakes.calls.push("copy");
      const next = fakes.copies.shift();
      if (!next) {
        throw new Error("no more copies");
      }
      return next;
    },
    db,
    now: () => {
      clock += 1;
      return clock;
    },
    r2KeyPrefix: undefined,
    settleMs: 20_000,
    sleep: (ms) => {
      fakes.calls.push(`sleep:${ms}`);
      return Promise.resolve();
    },
    vault: () => ({
      finishMove: () => {
        fakes.calls.push("finishMove");
        return fakes.restartFails
          ? Promise.reject(new Error("vault unavailable"))
          : Promise.resolve({ restarted: ["card_1"] });
      },
      releaseAccount: () => {
        fakes.calls.push("releaseAccount");
        fakes.vaultMarked = false;
        return Promise.resolve();
      },
      activeJobs: () => Promise.resolve(fakes.active.shift() ?? []),
      unfinishedCards: () => Promise.resolve(["card_1", "card_2"]),
      takeAccount: () => {
        fakes.calls.push("takeAccount");
        fakes.vaultMarked = true;
        return Promise.resolve({ leasesCleared: 2 });
      },
    }),
  };
  return { db, deps, fakes };
};

const stepNames = (result: { steps: { step: string }[] }) =>
  result.steps.map((s) => s.step);

describe("moveAccount", () => {
  test("moves an account: copy until stable, commit, then finish", async () => {
    const { db, deps, fakes } = setup([
      report([table({ written: 5 })]),
      report([table()]),
    ]);
    // The owner row the copy wrote.
    await db
      .prepare(
        "INSERT INTO users (id, creation_time, teak_user_id, email, email_verified) VALUES ('k57owner', 1, ?, 'mover@example.com', 1)"
      )
      .bind(USER)
      .run();
    const result = await moveAccount(deps, USER);
    expect(result).toMatchObject({ error: null, outcome: "moved" });
    // It carries Convex's moved mark, so the audit finds no drift there.
    expect(
      await db
        .prepare(
          "SELECT moved_to_cloudflare_at AS at FROM users WHERE id = 'k57owner'"
        )
        .first()
    ).toEqual({ at: 1234 });
    expect(stepNames(result)).toEqual([
      "precopy",
      "check_jobs",
      "mark_moving",
      "settle",
      "check_storage",
      "fence_convex",
      "copy",
      "copy",
      "check_jobs",
      "take_vault",
      "commit",
      "settle",
      "audit",
      "convex_marker",
      "restart_cards",
    ]);
    expect(fakes.calls).toEqual([
      "precopy",
      "sleep:20000",
      "setMoved:true",
      "copy",
      "copy",
      "takeAccount",
      "sleep:20000",
      "digests",
      "setMoved:true",
      "finishMove",
    ]);
    expect(await readAccount(db, USER)).toMatchObject({
      backend: "cloudflare",
      move_id: null,
      workos_user_id: "user_mover",
    });
    const run = await db
      .prepare("SELECT outcome, error FROM account_moves WHERE id = ?")
      .bind(result.moveId)
      .first();
    expect(run).toEqual({ outcome: "moved", error: null });
    const logged = await db
      .prepare("SELECT count(*) AS n FROM account_move_steps WHERE move_id = ?")
      .bind(result.moveId)
      .first<{ n: number }>();
    expect(logged?.n).toBe(result.steps.length);
  });

  test("a copy that doesn't match rolls back to Convex and keeps the vault", async () => {
    const { db, deps, fakes } = setup([
      report([table({ ok: false, target: digest("b") })]),
    ]);
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("rolled_back");
    expect(result.error).toContain("copy pass 1 doesn't match Convex: cards");
    expect(stepNames(result).slice(-2)).toEqual(["copy", "rollback"]);
    expect(await readAccount(db, USER)).toMatchObject({
      backend: "convex",
      move_id: null,
    });
    // The fence is taken back before the row returns to Convex, then Convex
    // starts over the cards the copy found unfinished.
    expect(fakes.calls.slice(-3)).toEqual([
      "releaseAccount",
      "setMoved:false",
      "restartCards:card_1,card_2",
    ]);
    expect(result.steps.at(-1)?.detail).toMatchObject({
      restarted: { candidates: 2, restarted: 1 },
    });
    expect(fakes.facts?.moved).toBe(false);
    expect(fakes.vaultMarked).toBe(false);
  });

  test("a rollback Convex can't unfence leaves the account moving for a rerun", async () => {
    const { db, deps, fakes } = setup([
      report([table({ ok: false, target: digest("b") })]),
    ]);
    const setMoved = deps.convex.setMoved;
    deps.convex.setMoved = (id, moved) =>
      moved ? setMoved(id, moved) : Promise.reject(new Error("Convex down"));
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("rolled_back");
    expect(result.steps.at(-1)).toMatchObject({
      step: "rollback",
      outcome: "failed",
    });
    expect((await readAccount(db, USER))?.backend).toBe("moving");
    expect(fakes.facts?.moved).toBe(true);

    // The held run is over, so a rerun takes over and finishes the move.
    fakes.copies.push(report([table()]));
    deps.convex.setMoved = setMoved;
    expect((await moveAccount(deps, USER)).outcome).toBe("moved");
    expect((await readAccount(db, USER))?.backend).toBe("cloudflare");
  });

  test("storage named differently on each side stops before any copy", async () => {
    const { db, deps, fakes } = setup([], { filesKeyPrefix: "dev/" });
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("rolled_back");
    expect(stepNames(result)).toEqual([
      "precopy",
      "check_jobs",
      "mark_moving",
      "settle",
      "check_storage",
      "rollback",
    ]);
    expect(fakes.calls).not.toContain("copy");
    expect(fakes.calls).not.toContain("setMoved:true");
    // Never fenced, so Convex's work ran on: nothing to restart.
    expect(fakes.calls.some((c) => c.startsWith("restartCards"))).toBe(false);
    expect((await readAccount(db, USER))?.backend).toBe("convex");
  });

  test("a warm-up copy that fails leaves the account on Convex, unheld", async () => {
    const { db, deps } = setup([]);
    deps.copy = () => Promise.reject(new Error("Convex unreachable"));
    const result = await moveAccount(deps, USER);
    expect(result).toMatchObject({
      error: "Convex unreachable",
      outcome: "failed",
    });
    expect(await readAccount(db, USER)).toMatchObject({
      backend: "convex",
      move_id: null,
    });
  });

  test("a copy still changing after three passes moves on the third", async () => {
    const changing = () => report([table({ written: 1 })]);
    const { deps, fakes } = setup([changing(), changing(), changing()]);
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("moved");
    expect(fakes.calls.filter((c) => c === "copy")).toHaveLength(3);
  });

  test("a failure after the commit is finished by a rerun", async () => {
    const { db, deps, fakes } = setup([report([table()])]);
    fakes.restartFails = true;
    const first = await moveAccount(deps, USER);
    expect(first).toMatchObject({
      error: "vault unavailable",
      outcome: "failed",
    });
    // Committed: the account stays on teak-api.
    expect((await readAccount(db, USER))?.backend).toBe("cloudflare");

    fakes.restartFails = false;
    fakes.calls.length = 0;
    const rerun = await moveAccount(deps, USER);
    expect(rerun.outcome).toBe("moved");
    expect(stepNames(rerun)).toEqual([
      "resume",
      "settle",
      "audit",
      "convex_marker",
      "restart_cards",
    ]);
    expect(rerun.steps[2]?.outcome).toBe("skipped");
    expect(fakes.calls).not.toContain("copy");
  });

  test("a commit whose log fails stays committed, its vault marked", async () => {
    const { db, deps, fakes } = setup([report([table()])]);
    // The step log's batch for `commit` fails, after the row committed.
    const commitLogs = new WeakSet<object>();
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...values: unknown[]) => {
        const bound = bind(...values);
        if (
          sql.startsWith("INSERT INTO account_move_steps") &&
          values[1] === "commit"
        ) {
          commitLogs.add(bound);
        }
        return bound;
      };
      return statement;
    }) as typeof db.prepare;
    const batch = db.batch.bind(db);
    db.batch = ((statements: D1PreparedStatement[]) =>
      statements.some((statement) => commitLogs.has(statement))
        ? Promise.reject(new Error("D1 busy"))
        : batch(statements)) as typeof db.batch;
    const result = await moveAccount(deps, USER);
    expect(result).toMatchObject({ error: "D1 busy", outcome: "failed" });
    expect((await readAccount(db, USER))?.backend).toBe("cloudflare");
    expect(fakes.calls).not.toContain("releaseAccount");
    expect(fakes.vaultMarked).toBe(true);
  });

  test("an export running on Convex holds the move off, before or after the fence", async () => {
    const early = setup([]);
    early.fakes.active = [["export:job_1"]];
    expect(await moveAccount(early.deps, USER)).toMatchObject({
      outcome: "failed",
    });
    expect(await readAccount(early.db, USER)).toMatchObject({
      backend: "convex",
      move_id: null,
    });
    expect(early.fakes.calls).not.toContain("setMoved:true");

    // One that started just before the fence: found on the held copy.
    const late = setup([report([table()])]);
    late.fakes.active = [[], ["import:job_2"]];
    const result = await moveAccount(late.deps, USER);
    expect(result.outcome).toBe("rolled_back");
    expect(result.error).toContain("still running");
    expect(late.fakes.calls).not.toContain("takeAccount");
    expect(late.fakes.facts?.moved).toBe(false);
    expect((await readAccount(late.db, USER))?.backend).toBe("convex");
  });

  test("a run that lost the account to a later move leaves its state alone", async () => {
    const { db, deps, fakes } = setup([]);
    // This run's copy outlives the stale window; a later run takes over and
    // commits while it waits.
    deps.copy = async (_id, moveId) => {
      if (moveId === null) {
        return report([table()]);
      }
      await db
        .prepare(
          "UPDATE accounts SET backend = 'cloudflare', move_id = NULL WHERE teak_user_id = ?"
        )
        .bind(USER)
        .run();
      fakes.vaultMarked = true;
      return report([table({ ok: false, target: digest("b") })]);
    };
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("rolled_back");
    expect(result.steps.at(-1)).toMatchObject({
      step: "rollback",
      outcome: "skipped",
    });
    expect(fakes.calls).not.toContain("releaseAccount");
    expect(fakes.calls).not.toContain("setMoved:false");
    expect(fakes.vaultMarked).toBe(true);
    expect((await readAccount(db, USER))?.backend).toBe("cloudflare");
  });

  test("refuses while another live move holds the account", async () => {
    const { db, deps } = setup([report([table()])]);
    await registerAccount(db, {
      backend: "convex",
      teakUserId: USER,
      workosUserId: "user_mover",
    });
    await db
      .prepare(
        "INSERT INTO account_moves (id, teak_user_id, started_at, heartbeat_at, outcome) VALUES ('other', ?, ?, ?, 'running')"
      )
      .bind(USER, deps.now(), deps.now())
      .run();
    await setAccountBackend(db, USER, {
      from: ["convex"],
      holder: "other",
      to: "moving",
    });
    const result = await moveAccount(deps, USER);
    expect(result).toMatchObject({
      error: "Another move holds the account",
      outcome: "failed",
    });
    // The live move keeps it.
    expect(await readAccount(db, USER)).toMatchObject({
      backend: "moving",
      move_id: "other",
    });
  });

  test("takes over from a move that died, its fence in place", async () => {
    const { db, deps } = setup([report([table()])], { moved: true });
    await registerAccount(db, {
      backend: "convex",
      teakUserId: USER,
      workosUserId: "user_mover",
    });
    const long = deps.now() - STALE_MOVE_MS - 1;
    await db
      .prepare(
        "INSERT INTO account_moves (id, teak_user_id, started_at, heartbeat_at, outcome) VALUES ('dead', ?, ?, ?, 'running')"
      )
      .bind(USER, long, long)
      .run();
    await setAccountBackend(db, USER, {
      from: ["convex"],
      holder: "dead",
      to: "moving",
    });
    const result = await moveAccount(deps, USER);
    expect(result.outcome).toBe("moved");
    const dead = await db
      .prepare("SELECT outcome FROM account_moves WHERE id = 'dead'")
      .first();
    expect(dead).toEqual({ outcome: "failed" });
  });

  test("an account Convex doesn't have, or already marks moved, isn't touched", async () => {
    const missing = setup([]);
    missing.fakes.facts = null;
    expect((await moveAccount(missing.deps, USER)).error).toBe(
      "Convex has no such account"
    );
    expect(await readAccount(missing.db, USER)).toBeNull();

    const marked = setup([], { moved: true });
    expect((await moveAccount(marked.deps, USER)).outcome).toBe("failed");
    expect(await readAccount(marked.db, USER)).toBeNull();
  });
});

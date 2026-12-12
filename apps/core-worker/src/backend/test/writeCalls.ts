import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import type { PublicApiOperationId } from "@teak/api/contract";
import { Effect } from "effect";
import { backgroundContext } from "../background/context";
import { dispatchSpecFor, runTask } from "../background/dispatch";
import type { AnyTable } from "../schema/table";
import "../background/kinds";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { workflowDispatches } from "../vault/schema";
import { vaultRows } from "../vault/vaultSql";
import { writeAnswer } from "../writes/serve";
import { VaultDocs } from "../writes/store";
import { SESSION_ID, USER_ID } from "./authKit";
import { type Scenario, TEAK_USER } from "./vaultScenario";

// Runs ported writes in a test vault the way the routes do: an app API
// mutation for the vault's owner (or no one), and a `/v1` write for it.

/** A verified session for the vault's owner, as the routes resolve one. */
export const testSession = (teakUserId: string): SessionCaller => ({
  claims: { sub: USER_ID, sid: SESSION_ID, email_verified: true },
  emailVerified: true,
  owner: { status: "ok", teakUserId },
  sessionId: SESSION_ID,
  workosUserId: USER_ID,
});

export const writeApp = (
  world: Scenario,
  name: AppApiFunctionName,
  args: unknown = {},
  {
    teakUserId = TEAK_USER,
    env = {},
    session = teakUserId ? testSession(teakUserId) : null,
  }: {
    teakUserId?: string | null;
    env?: Partial<ReadEnv> & object;
    session?: SessionCaller | null;
  } = {}
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* writeAnswer(
        world.writeStores,
        { ...world.env, ...env },
        {
          kind: "app",
          name,
          body: JSON.stringify(args),
          requestUrl: "https://api.teakvault.com/app",
          session,
          teakUserId,
        }
      );
      return {
        status: response.status,
        headers: new Headers(response.headers as [string, string][]),
        body: JSON.parse(response.body) as any,
      };
    })
  );

export const writeV1 = (
  world: Scenario,
  operationId: PublicApiOperationId,
  {
    body,
    idempotencyKey = null,
    params = {},
    session = null,
    env = {},
    url = "https://api.teakvault.com/v1",
  }: {
    body?: unknown;
    env?: Partial<ReadEnv> & object;
    idempotencyKey?: string | null;
    params?: Record<string, string>;
    /** A Teak app's session; null for an API key. */
    session?: SessionCaller | null;
    url?: string;
  } = {}
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const response = yield* writeAnswer(
        world.writeStores,
        { ...world.env, ...env },
        {
          kind: "v1",
          body: body === undefined ? "" : JSON.stringify(body),
          cardSource: session ? "web" : "api",
          idempotencyKey,
          operationId,
          params,
          session,
          teakUserId: TEAK_USER,
          url,
        }
      );
      return {
        status: response.status,
        headers: new Headers(response.headers as [string, string][]),
        body: response.body ? (JSON.parse(response.body) as any) : null,
      };
    })
  );

/** Every document of a vault table, oldest first. */
export const documents = <D = Record<string, any>>(
  world: Scenario,
  table: AnyTable
): D[] => {
  const docs = new VaultDocs(world.writeStores.vault);
  return docs.all<D>(table);
};

/** The cards whose search row matches an FTS5 query, through the index. */
export const searchHits = (world: Scenario, match: string): string[] => {
  const { sql } = world.writeStores.vault;
  return vaultRows<{ card_id: string }>(
    sql`SELECT d.card_id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH ${match}`
  ).map((row) => row.card_id);
};

/** The vault tasks waiting in the outbox, oldest first. */
export const queuedTasks = (world: Scenario) =>
  documents(world, workflowDispatches)
    .filter((row) => row.kind === "vaultTask" && row.state === "pending")
    .sort((a, b) => a.notBefore - b.notBefore)
    .map((row) => ({
      args: row.params.args,
      name: row.params.name,
      runAt: row.notBefore,
    }));

/**
 * Runs the vault tasks due by `now` as the outbox flush does, oldest first,
 * until none is due (a task may queue the next). Other outbox rows stay.
 */
export const runTasks = (world: Scenario, now: number = Date.now()) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const spec = dispatchSpecFor("vaultTask");
      if (spec?.delivery !== "task") {
        throw new Error("vaultTask is not registered");
      }
      const bg = backgroundContext(
        world.writeStores,
        world.env,
        TEAK_USER,
        () => now
      );
      while (true) {
        const due = documents(world, workflowDispatches)
          .filter(
            (row) =>
              row.kind === "vaultTask" &&
              row.state === "pending" &&
              row.notBefore <= now
          )
          .sort((a, b) => a.notBefore - b.notBefore);
        if (due.length === 0) {
          return;
        }
        for (const row of due) {
          yield* Effect.promise(() =>
            bg.write((ctx) => runTask(ctx, row, spec))
          );
        }
      }
    })
  );

import type { PublicApiOperationId } from "@teak/api/contract";
import { decodeV1Request } from "@teak/api/requestCheck";
import { Effect } from "effect";
import { backgroundContext } from "../background/context";
import { dispatchSpecFor, runTask } from "../background/dispatch";
import type { AnyTable } from "../schema/table";
import "../background/kinds";
import type { ReadEnv, SessionCaller } from "../reads/context";
import { workflowDispatches } from "../vault/schema";
import { vaultRows } from "../vault/vaultSql";
import { writeAnswer } from "../writes/serve";
import { type VaultDoc, VaultDocs } from "../writes/store";
import { servesV1Write } from "../writes/v1/serve";
import { SESSION_ID, USER_ID } from "./authKit";
import { callV1 } from "./readCalls";
import { type Scenario, TEAK_USER } from "./vaultScenario";

export const testSession = (teakUserId: string): SessionCaller => ({
  claims: { sub: USER_ID, sid: SESSION_ID, email_verified: true },
  emailVerified: true,
  owner: { status: "ok", teakUserId },
  sessionId: SESSION_ID,
  workosUserId: USER_ID,
});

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
    session?: SessionCaller | null;
    url?: string;
  } = {}
) =>
  Effect.gen(function* () {
    const decoded = decodeV1Request(operationId, {
      body: body === undefined ? "" : JSON.stringify(body),
      params,
      query: new URL(url).searchParams,
    });
    if ("refusal" in decoded) {
      return {
        status: 400,
        headers: new Headers(),
        body: decoded.refusal as any,
      };
    }
    const response = yield* writeAnswer(
      world.writeStores,
      { ...world.env, ...env },
      {
        kind: "v1",
        input: decoded.input,
        cardSource: session ? "web" : "api",
        idempotencyKey,
        operationId,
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
  });

/** A Teak app's `/v1` call, signed in as the vault's owner. */
export const asUser = (
  world: Scenario,
  operationId: PublicApiOperationId,
  {
    body,
    env,
    params,
    query = {},
    session = testSession(TEAK_USER),
  }: {
    body?: unknown;
    env?: Partial<ReadEnv> & object;
    params?: Record<string, string>;
    query?: Record<string, string>;
    session?: SessionCaller;
  } = {}
): ReturnType<typeof writeV1> => {
  const url = `https://api.teakvault.com/v1?${new URLSearchParams(query)}`;
  return servesV1Write(operationId)
    ? writeV1(world, operationId, { body, env, params, session, url })
    : Effect.map(
        callV1(world, operationId, params, url, { caller: session, env }),
        (answer) => ({ ...answer, headers: new Headers() })
      );
};

export const documents = <D = Record<string, any>>(
  world: Scenario,
  table: AnyTable
): D[] => {
  const docs = new VaultDocs(world.writeStores.vault);
  return Effect.runSync(docs.all<VaultDoc>(table)) as D[];
};

export const searchHits = (world: Scenario, match: string): string[] => {
  const { sql } = world.writeStores.vault;
  return Effect.runSync(
    vaultRows<{ card_id: string }>(
      sql`SELECT d.card_id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH ${match}`
    )
  ).map((row) => row.card_id);
};

export const queuedTasks = (world: Scenario) =>
  documents(world, workflowDispatches)
    .filter((row) => row.kind === "vaultTask" && row.state === "pending")
    .sort((a, b) => a.notBefore - b.notBefore)
    .map((row) => ({
      args: row.params.args,
      name: row.params.name,
      runAt: row.notBefore,
    }));

export const runTasks = (world: Scenario, now: number = Date.now()) =>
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
        yield* bg.writing((ctx) => runTask(ctx, row as never, spec));
      }
    }
  });

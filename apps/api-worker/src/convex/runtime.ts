import { AsyncLocalStorage } from "node:async_hooks";
import type { UserIdentity } from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import {
  type FunctionKind,
  functionNamed,
  UnservedFunctionError,
} from "./functions";
import {
  getDocument,
  type Homes,
  type PageArgs,
  type Read,
  runPage,
  runQuery,
  type SerializedQuery,
} from "./query";
import { allTables, tableDef } from "./tables";
import { validateArgs } from "./validate";

// A Convex backend for Convex's own function code, over teak-api's storage.
// `convex/server` builds `ctx.db`, `ctx.auth` and `ctx.runQuery` on a few
// "syscalls" a Convex deployment answers (`globalThis.Convex`); teak-api
// answers them from the vault and D1, so a query or action from
// packages/convex runs here unchanged and returns what it returns on Convex.
//
// Reads only, for now: a write (`runMutation`, `ctx.scheduler`, storage)
// fails with WritesNotServedError, which names the call.
//
// Each run's state (its storage, caller and open queries) lives in an
// AsyncLocalStorage, so runs that overlap in one isolate or Durable Object
// never see each other's.

interface Run {
  homes: Homes;
  identity: UserIdentity | null;
  nextQueryId: number;
  queries: Map<
    number,
    { iterator: AsyncGenerator<Read> | null; query: SerializedQuery }
  >;
}

const runs = new AsyncLocalStorage<Run>();

const currentRun = (): Run => {
  const run = runs.getStore();
  if (!run) {
    throw new Error("A Convex function ran outside a teak-api run");
  }
  return run;
};

/** Thrown for a call that would write; reads come first (phase 10). */
export class WritesNotServedError extends Error {
  constructor(what: string) {
    super(`teak-api doesn't serve writes yet: ${what}`);
    this.name = "WritesNotServedError";
  }
}

// A Convex document ID: lowercase base32 (see validate.ts).
const CONVEX_ID = /^[0-9a-z]{31,37}$/u;

const normalizeId = (run: Run, table: string, idString: string) => {
  if (!CONVEX_ID.test(idString)) {
    return null;
  }
  let def: ReturnType<typeof tableDef>;
  try {
    def = tableDef(table);
  } catch {
    return idString;
  }
  // An ID names its table. A stored row settles it; otherwise any
  // well-formed ID reads as one, and a get of it finds nothing, which is
  // what callers of normalizeId go on to do.
  const allSync = def.home === "vault" ? run.homes.vault.allSync : undefined;
  if (!allSync) {
    return idString;
  }
  const [row] = allSync(
    `SELECT 1 AS found FROM "${def.codec.name}" WHERE "id" = ? LIMIT 1`,
    [idString]
  );
  if (row) {
    return idString;
  }
  for (const other of allTables()) {
    if (other.home !== "vault" || other.name === table) {
      continue;
    }
    const [elsewhere] = allSync(
      `SELECT 1 AS found FROM "${other.codec.name}" WHERE "id" = ? LIMIT 1`,
      [idString]
    );
    if (elsewhere) {
      return null;
    }
  }
  return idString;
};

const syscall = (op: string, jsonArgs: string): string => {
  const args = JSON.parse(jsonArgs) as Record<string, unknown>;
  const run = currentRun();
  switch (op) {
    case "1.0/queryStream": {
      const queryId = run.nextQueryId++;
      run.queries.set(queryId, {
        iterator: null,
        query: args.query as SerializedQuery,
      });
      return JSON.stringify({ queryId });
    }
    case "1.0/queryCleanup": {
      const queryId = args.queryId as number;
      void run.queries.get(queryId)?.iterator?.return(undefined);
      run.queries.delete(queryId);
      return JSON.stringify({});
    }
    case "1.0/db/normalizeId":
      return JSON.stringify({
        id: normalizeId(run, args.table as string, args.idString as string),
      });
    case "1.0/getSnapshotTs":
      return JSON.stringify(convexToJson(BigInt(Date.now()) * 1_000_000n));
    default:
      throw new UnservedFunctionError(op, "this syscall isn't served");
  }
};

/** Convex's error envelope across a syscall: the message and, for a ConvexError, its data. */
const syscallError = (error: unknown) => {
  if (
    error &&
    typeof error === "object" &&
    Symbol.for("ConvexError") in error
  ) {
    const data = (error as { data?: unknown }).data;
    return Object.assign(new Error((error as Error).message), {
      data:
        typeof data === "string"
          ? JSON.parse(data)
          : convexToJson((data ?? null) as Value),
    });
  }
  return error;
};

const functionName = (args: Record<string, unknown>): string => {
  if (typeof args.name === "string") {
    return args.name;
  }
  throw new UnservedFunctionError(
    String(args.reference ?? args.functionHandle ?? "a function"),
    "component and handle calls aren't served"
  );
};

/**
 * Runs a registered function by name, as the current caller, in a run of
 * its own (its own open queries), and answers its result as Convex JSON.
 */
const callFunction = async (
  kind: FunctionKind,
  name: string,
  argsJson: unknown
): Promise<unknown> => {
  if (kind === "mutation") {
    throw new WritesNotServedError(`mutation ${name}`);
  }
  const parent = currentRun();
  const fn = functionNamed(name, kind);
  const args = jsonToConvex(argsJson as never);
  validateArgs(fn.exportArgs(), args);
  const argsString = JSON.stringify(convexToJson([args] as Value));
  const child: Run = {
    homes: parent.homes,
    identity: parent.identity,
    nextQueryId: 0,
    queries: new Map(),
  };
  try {
    const result = await runs.run(child, () =>
      kind === "query"
        ? (fn.invokeQuery?.(argsString) ??
          Promise.reject(new Error(`${name} can't run`)))
        : (fn.invokeAction?.(crypto.randomUUID(), argsString) ??
          Promise.reject(new Error(`${name} can't run`)))
    );
    return JSON.parse(result);
  } catch (error) {
    throw syscallError(error);
  }
};

const asyncSyscall = async (op: string, jsonArgs: string): Promise<string> => {
  const args = JSON.parse(jsonArgs) as Record<string, unknown>;
  const run = currentRun();
  switch (op) {
    case "1.0/get": {
      if (args.isSystem) {
        return JSON.stringify(null);
      }
      const document = await getDocument(
        run.homes,
        args.table as string | undefined,
        jsonToConvex(args.id as never) as string,
        allTables
      );
      return JSON.stringify(document);
    }
    case "1.0/queryStreamNext": {
      const entry = run.queries.get(args.queryId as number);
      if (!entry) {
        throw new Error("Bad queryId");
      }
      entry.iterator ??= runQuery(run.homes, entry.query);
      const next = await entry.iterator.next();
      return JSON.stringify(
        next.done
          ? { value: null, done: true }
          : { value: next.value.json, done: false }
      );
    }
    case "1.0/queryPage":
      return JSON.stringify(
        await runPage(run.homes, args as unknown as PageArgs)
      );
    case "1.0/count": {
      const def = tableDef(args.table as string);
      const home = def.home === "vault" ? run.homes.vault : run.homes.global;
      const [row] = await home.all(
        `SELECT count(*) AS n FROM "${def.codec.name}"`,
        []
      );
      return JSON.stringify(Number(row?.n ?? 0));
    }
    case "1.0/getUserIdentity":
      return JSON.stringify(run.identity);
    case "1.0/runUdf":
      return JSON.stringify(
        await callFunction(
          args.udfType as FunctionKind,
          functionName(args),
          args.args
        )
      );
    case "1.0/actions/query":
      return JSON.stringify(
        await callFunction("query", functionName(args), args.args)
      );
    case "1.0/actions/action":
      return JSON.stringify(
        await callFunction("action", functionName(args), args.args)
      );
    case "1.0/actions/mutation":
      throw new WritesNotServedError(`mutation ${functionName(args)}`);
    case "1.0/schedule":
    case "1.0/actions/schedule":
      throw new WritesNotServedError("ctx.scheduler");
    default:
      if (op.startsWith("1.0/storage") || op.startsWith("storage/")) {
        throw new WritesNotServedError(`Convex storage (${op})`);
      }
      throw new UnservedFunctionError(op, "this syscall isn't served");
  }
};

const jsSyscall = (op: string) => {
  throw new UnservedFunctionError(op, "this syscall isn't served");
};

let installed = false;

/** Answers Convex's syscalls in this isolate. Idempotent. */
export const installConvexRuntime = () => {
  if (installed) {
    return;
  }
  installed = true;
  (globalThis as { Convex?: unknown }).Convex = {
    syscall,
    asyncSyscall,
    jsSyscall,
  };
};

export interface Caller {
  homes: Homes;
  /** The caller's identity as Convex's `ctx.auth` gives it. */
  identity: UserIdentity | null;
}

/** Runs `work` as a Convex call by `caller`: its functions read `caller.homes`. */
export const runAsConvex = <T>(
  caller: Caller,
  work: () => Promise<T>
): Promise<T> => {
  installConvexRuntime();
  return runs.run({ ...caller, nextQueryId: 0, queries: new Map() }, work);
};

/** An HTTP action (`httpAction(...)`) from packages/convex, run on `request`. */
export const runHttpAction = (
  caller: Caller,
  action: unknown,
  request: Request
): Promise<Response> => {
  const invoke = (
    action as { invokeHttpAction?: (r: Request) => Promise<Response> }
  ).invokeHttpAction;
  if (!invoke) {
    throw new Error("not an HTTP action");
  }
  return runAsConvex(caller, () => invoke(request));
};

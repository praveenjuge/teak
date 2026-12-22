import { jest, mock } from "bun:test";
import { PUBLIC_API_OPERATIONS } from "@teak/api/contract";
import { Deferred, Effect } from "effect";

interface Request {
  args: Record<string, unknown>;
  path: string;
}
interface Call extends Request {
  kind: "mutation";
}
interface Pending extends Request {
  answer: Deferred.Deferred<unknown, unknown>;
}

const V1_GET_WRITES = new Set([
  "listSessions",
  "getExportDownloadUrl",
  "getImportReportUrl",
]);

const realSetTimeout = globalThis.setTimeout.bind(globalThis);
/** Lets waiting work go on, whether or not the test fakes its timers. */
const turn = Effect.callback<void>((resume) => {
  realSetTimeout(() => resume(Effect.void), 0);
});

/** What a handler answers a write with: a value, or an Effect or Promise of one. */
const answered = (answer: unknown): Effect.Effect<unknown, unknown> => {
  if (Effect.isEffect(answer)) {
    return answer as Effect.Effect<unknown, unknown>;
  }
  return answer instanceof Promise
    ? Effect.tryPromise({ try: () => answer, catch: (error) => error })
    : Effect.succeed(answer);
};

export async function createAppTransport() {
  const realAppApi = await import("@/lib/appApi");
  const { openAppStore } = await import("./store");
  const { hashKey } = await import("@/lib/appStore");
  // The app's own store and policies, without retries.
  const client = openAppStore({ retry: false });
  const seeds = new Map<string, unknown>();
  const rules: {
    match: (args: Record<string, unknown>) => boolean;
    path: string;
    result: unknown;
  }[] = [];
  const ruleFor = (path: string, args: Record<string, unknown>) =>
    rules.findLast((rule) => rule.path === path && rule.match(args));
  const requests: Request[] = [];
  const calls: Call[] = [];
  const pending: Pending[] = [];
  let invoke: (call: Call) => unknown = () => null;

  const isRead = (path: string) =>
    PUBLIC_API_OPERATIONS[path as keyof typeof PUBLIC_API_OPERATIONS]
      ?.method === "GET" && !V1_GET_WRITES.has(path);

  const appCall = (path: string, args: Record<string, unknown> = {}) =>
    Effect.suspend(() => {
      if (!isRead(path)) {
        const call: Call = { kind: "mutation", path, args };
        calls.push(call);
        return answered(invoke(call));
      }
      requests.push({ path, args });
      const rule = ruleFor(path, args);
      if (rule || seeds.has(path)) {
        const value = rule ? rule.result : seeds.get(path);
        return value instanceof Error
          ? Effect.fail(value)
          : Effect.succeed(value);
      }
      const answer = Deferred.makeUnsafe<unknown, unknown>();
      pending.push({ path, args, answer });
      return Deferred.await(answer);
    });
  mock.module("@/lib/appApi", () => ({ ...realAppApi, appCall }));

  const reply = Effect.fnUntraced(function* (
    path: string,
    result: unknown,
    match: (args: Record<string, unknown>) => boolean = () => true
  ) {
    const told: Record<string, unknown>[] = [];
    for (const entry of pending.splice(0)) {
      if (entry.path === path && match(entry.args)) {
        told.push(entry.args);
        yield* result instanceof Error
          ? Deferred.fail(entry.answer, result)
          : Deferred.succeed(entry.answer, result);
      } else {
        pending.push(entry);
      }
    }
    for (const query of client.findAll({ queryKey: ["app", path] })) {
      const [, , args, pages] = query.queryKey as [
        string,
        string,
        Record<string, unknown>,
        string?,
      ];
      if (
        pages ||
        result instanceof Error ||
        query.query.state.data === undefined ||
        !match(args)
      ) {
        continue;
      }
      told.push(args);
      client.setQueryData(query.queryKey, result);
    }
    if (result instanceof Error) {
      return yield* turn;
    }
    if (told.length === 0) {
      rules.push({ match, path, result });
    }
    for (const args of told) {
      const key = hashKey([path, args]);
      rules.push({
        match: (other) => hashKey([path, other]) === key,
        path,
        result,
      });
    }
    yield* turn;
  });

  return {
    client,
    requests,
    calls,
    onCall: (handler: typeof invoke) => {
      invoke = handler;
    },
    reset: () => {
      client.clear();
      seeds.clear();
      rules.length = 0;
      requests.length = 0;
      calls.length = 0;
      pending.length = 0;
      invoke = () => null;
    },
    seed: (path: string, result: unknown) => {
      seeds.set(path, result);
    },
    settle: () =>
      Effect.gen(function* () {
        for (let tick = 0; tick < 10; tick += 1) {
          if (jest.isFakeTimers()) {
            jest.advanceTimersByTime(0);
          }
          yield* turn;
        }
      }),
    reply,
  };
}

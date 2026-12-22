import { jest, mock } from "bun:test";
import { PUBLIC_API_OPERATIONS } from "@teak/api/contract";
import { Effect } from "effect";
import type { ReactNode } from "react";

interface Request {
  args: Record<string, unknown>;
  path: string;
}
interface Call extends Request {
  kind: "mutation";
}
interface Pending extends Request {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
}

const V1_GET_WRITES = new Set([
  "listSessions",
  "getExportDownloadUrl",
  "getImportReportUrl",
]);

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

export async function createAppTransport() {
  const realAppApi = await import("@/lib/appApi");
  const { makeAppStore } = await import("@/lib/appQueryClient");
  const { hashKey } = await import("@/lib/appStore");
  const { AppStoreProvider } = await import("./appStoreReact");
  // The app's own store and policies, without retries.
  const client = makeAppStore({ retry: false });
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
  let invoke: (call: Call) => Promise<unknown> = async () => null;

  const isRead = (path: string) =>
    PUBLIC_API_OPERATIONS[path as keyof typeof PUBLIC_API_OPERATIONS]
      ?.method === "GET" && !V1_GET_WRITES.has(path);

  const callV1 = (path: string, args: Record<string, unknown> = {}) => {
    if (!isRead(path)) {
      const call: Call = { kind: "mutation", path, args };
      calls.push(call);
      return invoke(call);
    }
    requests.push({ path, args });
    const rule = ruleFor(path, args);
    if (rule || seeds.has(path)) {
      const value = rule ? rule.result : seeds.get(path);
      return value instanceof Error
        ? Promise.reject(value)
        : Promise.resolve(value);
    }
    return new Promise((resolve, reject) => {
      pending.push({ path, args, reject, resolve });
    });
  };
  const appCall = (path: string, args: Record<string, unknown> = {}) =>
    Effect.tryPromise({
      try: () => callV1(path, args),
      catch: (error) => error,
    });
  mock.module("@/lib/appApi", () => ({ ...realAppApi, appCall, callV1 }));

  const reply = async (
    path: string,
    result: unknown,
    match: (args: Record<string, unknown>) => boolean = () => true
  ) => {
    const answered: Record<string, unknown>[] = [];
    for (const entry of pending.splice(0)) {
      if (entry.path === path && match(entry.args)) {
        answered.push(entry.args);
        if (result instanceof Error) {
          entry.reject(result);
        } else {
          entry.resolve(result);
        }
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
      answered.push(args);
      client.setQueryData(query.queryKey, result);
    }
    if (result instanceof Error) {
      return await new Promise((resolve) => realSetTimeout(resolve, 0));
    }
    if (answered.length === 0) {
      rules.push({ match, path, result });
    }
    for (const args of answered) {
      const key = hashKey([path, args]);
      rules.push({
        match: (other) => hashKey([path, other]) === key,
        path,
        result,
      });
    }
    await new Promise((resolve) => realSetTimeout(resolve, 0));
  };

  return {
    client,
    requests,
    calls,
    Provider: ({ children }: { children: ReactNode }) => (
      <AppStoreProvider store={client}>{children}</AppStoreProvider>
    ),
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
      invoke = async () => null;
    },
    seed: (path: string, result: unknown) => {
      seeds.set(path, result);
    },
    settle: async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        if (jest.isFakeTimers()) {
          jest.advanceTimersByTime(0);
          for (let turn = 0; turn < 20; turn += 1) {
            await Promise.resolve();
          }
        } else {
          await new Promise((resolve) => realSetTimeout(resolve, 0));
        }
      }
    },
    reply,
  };
}

import { Effect } from "effect";
import { VaultCallError } from "../backend/background/vaultCall";
import type { FinishedUpload } from "../backend/uploads/finishUpload";
import type { UserVault } from "../backend/vault/userVault";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import type { WorkflowRpcGuard } from "../protocol";
import type { VaultWorkflowCalls } from "../workflows/backend";

export interface VaultBinding {
  call: (
    vault: string,
    name: string,
    args: unknown,
    guard?: WorkflowRpcGuard
  ) => Promise<unknown>;
}

const target = (
  binding: VaultBinding,
  vault: string,
  guard?: WorkflowRpcGuard
): never =>
  new Proxy(
    {},
    {
      get: (_target, name) =>
        typeof name === "string" && name !== "then"
          ? (args: unknown) => binding.call(vault, name, args ?? {}, guard)
          : undefined,
    }
  ) as never;

export const fakeVaults = (binding: VaultBinding) => ({
  getByName: (): VaultWorkflowCalls => ({
    cardProcessing: (vault, guard) => target(binding, vault, guard),
    completeDispatch: (vault, args) =>
      binding.call(vault, "completeDispatch", args) as Promise<null>,
    exports: (vault) => target(binding, vault),
    imports: (vault) => target(binding, vault),
  }),
});

/** Vaults that only finish uploads, and the [owner, key] pairs asked for. */
export const finishingVaults = (answer: () => Promise<FinishedUpload>) => {
  const asked: string[][] = [];
  const namespace = {
    getByName: () => ({
      finishUpload: (owner: string, key: string) => {
        asked.push([owner, key]);
        return answer();
      },
    }),
  } as unknown as DurableObjectNamespace<UserVault>;
  return { asked, namespace };
};

export const TEST_VAULT = "teak_test_user";
export const TEST_SIGNING_SECRET = "test-files-signing-secret";

export const fakeVaultEnv = {
  FILES_BASE: "https://files.teakvault.com",
  FILES_SIGNING_SECRET: TEST_SIGNING_SECRET,
};

const READS = new Set([
  "getCardForLinkFetch",
  "getCardForProcessing",
  "getCardForScreenshot",
  "getExportCardsByIds",
  "getExportFolderNames",
  "getExportHighlights",
  "getExportSnapshotPage",
  "getFailureReportRows",
  "getImportJob",
  "isCancelRequested",
]);

export interface FakeCall {
  args: Record<string, unknown>;
  guard?: WorkflowRpcGuard;
  in?: string;
  kind: "mutation" | "query";
  name: string;
}

export type FakeHandler = (
  args: Record<string, unknown>,
  call: FakeCall
) => unknown | Promise<unknown>;

export class FakeVaultError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

const refusal = (error: unknown) =>
  error instanceof VaultCallError
    ? error
    : new VaultCallError(
        errorMessage(error),
        error instanceof FakeVaultError && error.code
          ? { code: error.code }
          : {}
      );

type Run = (
  name: string,
  args: Record<string, any>
) => Effect.Effect<any, VaultCallError>;

/**
 * The card-processing calls that make several writes in one transaction,
 * as the real target runs them (src/workflows/cardProcessing/vault/rpc.ts),
 * each part answered by its own handler. A test may still set a handler
 * for the whole call.
 */
const COMBINED: Record<
  string,
  (
    run: Run,
    args: Record<string, any>
  ) => Effect.Effect<unknown, VaultCallError>
> = {
  loadAndMark: (run, { cardId, held, stages }) =>
    Effect.gen(function* () {
      for (const write of held ?? []) {
        yield* run(
          write.kind === "link_metadata"
            ? "updateCardMetadata"
            : "updateCategorization",
          write.args
        );
      }
      const loaded = yield* run("getCardForProcessing", { cardId });
      if (stages.length > 0) {
        yield* run("markStagesInProgress", { cardId, stages });
      }
      return loaded;
    }),
  registerObjects: (run, { keys, userId }) =>
    Effect.gen(function* () {
      for (const key of new Set(keys as string[])) {
        if (!(yield* run("registerObject", { key, userId }))) {
          return false;
        }
      }
      return true;
    }),
  getCardForLinkFetch: (run, { cardId }) =>
    Effect.gen(function* () {
      return {
        card: yield* run("getCardForLinkFetchFacts", { cardId }),
        loaded: yield* run("getCardForProcessing", { cardId }),
      };
    }),
  startScreenshot: (run, { cardId }) =>
    Effect.gen(function* () {
      yield* run("markStagesInProgress", { cardId, stages: ["screenshot"] });
      return {
        card: yield* run("getCardForScreenshot", { cardId }),
        loaded: yield* run("getCardForProcessing", { cardId }),
      };
    }),
  saveScreenshot: (run, args) =>
    Effect.gen(function* () {
      yield* run("updateCardScreenshot", args);
      return yield* run("updateCardProcessing", {
        cardId: args.cardId,
        processingStatus: { screenshot: { status: "completed" } },
      });
    }),
  startPageArchive: (run, { cardId, key, userId }) =>
    Effect.gen(function* () {
      yield* run("markPageArchiveStage", { cardId, status: "in_progress" });
      return yield* run("registerObject", { key, userId });
    }),
  updateCardFileMetadata: (run, { colors, ...args }) =>
    Effect.gen(function* () {
      yield* run("updateCardFileMetadataFacts", args);
      if (colors) {
        yield* run("updateCardColors", { cardId: args.cardId, colors });
      }
      return null;
    }),
};

export const createFakeVault = (handlers: Record<string, FakeHandler>) => {
  const calls: FakeCall[] = [];
  const vaults: string[] = [];
  const handle = Effect.fn("fakeVault.handle")(function* (
    entry: Omit<FakeCall, "kind">
  ) {
    const call: FakeCall = {
      ...entry,
      kind: READS.has(entry.name) ? "query" : "mutation",
    };
    calls.push(call);
    const handler = handlers[call.name];
    if (!handler) {
      return yield* Effect.fail(
        refusal(new Error(`fake vault: no handler for ${call.name}`))
      );
    }
    return (
      (yield* tryCall({
        try: () => handler(call.args, call),
        catch: refusal,
      })) ?? null
    );
  });
  const binding: VaultBinding = {
    call: (vault, name, args, guard) =>
      Effect.runPromise(
        Effect.gen(function* () {
          vaults.push(vault);
          const combined =
            handlers[name] && !(name in SHARED_NAMES)
              ? undefined
              : COMBINED[name];
          if (combined) {
            return yield* combined(
              (part, partArgs) =>
                handle({
                  args: partArgs,
                  ...(guard ? { guard } : {}),
                  in: name,
                  name: PART_NAMES[part] ?? part,
                }),
              args as Record<string, unknown>
            );
          }
          return yield* handle({
            args: args as Record<string, unknown>,
            ...(guard ? { guard } : {}),
            name,
          });
        })
      ),
  };
  return {
    binding,
    calls,
    callsTo: (name: string) => calls.filter((entry) => entry.name === name),
    vaults,
  };
};

const PART_NAMES: Record<string, string> = {
  getCardForLinkFetchFacts: "getCardForLinkFetch",
  updateCardFileMetadataFacts: "updateCardFileMetadata",
};

const SHARED_NAMES = Object.fromEntries(
  Object.values(PART_NAMES).map((name) => [name, true])
);

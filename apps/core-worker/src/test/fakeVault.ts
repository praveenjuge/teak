import { Effect } from "effect";
import { VaultCallError } from "../backend/background/vaultCall";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import type { WorkflowRpcGuard } from "../protocol";
import type { VaultWorkflowCalls } from "../workflows/backend";

/**
 * A vault's calls, faked as one funnel: each method of a pipeline's vault
 * target (`cardProcessing`, `imports`, `exports`) and `completeDispatch`
 * arrive by name. `fakeVaults` turns it into a `USER_VAULT`.
 */
export interface VaultBinding {
  call: (
    vault: string,
    name: string,
    args: unknown,
    guard?: WorkflowRpcGuard
  ) => Promise<unknown>;
}

/** Every method by name, as the real target's stub answers it. */
const target = (
  binding: VaultBinding,
  vault: string,
  guard?: WorkflowRpcGuard
): never =>
  new Proxy(
    {},
    {
      // Not a thenable: the caller awaits the target to drop it.
      get: (_target, name) =>
        typeof name === "string" && name !== "then"
          ? (args: unknown) => binding.call(vault, name, args ?? {}, guard)
          : undefined,
    }
  ) as never;

/** A fake `USER_VAULT` whose every vault answers through `binding`. */
export const fakeVaults = (binding: VaultBinding) => ({
  getByName: (): VaultWorkflowCalls => ({
    cardProcessing: (vault, guard) => target(binding, vault, guard),
    completeDispatch: (vault, args) =>
      binding.call(vault, "completeDispatch", args) as Promise<null>,
    exports: (vault) => target(binding, vault),
    imports: (vault) => target(binding, vault),
  }),
});

export const TEST_VAULT = "teak_test_user";
export const TEST_SIGNING_SECRET = "test-files-signing-secret";

export const fakeVaultEnv = {
  FILES_BASE: "https://files.teakvault.com",
  FILES_SIGNING_SECRET: TEST_SIGNING_SECRET,
};

/** The calls that only read; every other call writes. */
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
  /** The call the op ran in, when one call made several (`loadAndMark`). */
  in?: string;
  kind: "mutation" | "query";
  name: string;
}

export type FakeHandler = (
  args: Record<string, unknown>,
  call: FakeCall
) => unknown | Promise<unknown>;

/** A function's refusal, carrying a code as a `ReadError` does. */
export class FakeVaultError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** What the vault throws for a refusal, as it crosses RPC. */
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

/**
 * The vault's workflow calls for tests: answers each call from `handlers`
 * and keeps every one it ran in `calls`, with the run's guard. A combined
 * call without its own handler runs as its parts, each kept in `calls`.
 * `binding` is what a vault's stub answers (`fakeVaults` turns it into a
 * `USER_VAULT`).
 */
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

/**
 * Parts named as the call they are part of: their handler answers the part,
 * so the call always runs as its parts.
 */
const PART_NAMES: Record<string, string> = {
  getCardForLinkFetchFacts: "getCardForLinkFetch",
  updateCardFileMetadataFacts: "updateCardFileMetadata",
};

const SHARED_NAMES = Object.fromEntries(
  Object.values(PART_NAMES).map((name) => [name, true])
);

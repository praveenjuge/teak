import type { Doc, Id } from "@teak/api/appApi/model";
import type { CardRunStage } from "@teak/shared/files/cardProcessing";
import type { DnsResolver, PinnedFetch } from "@teak/shared/files/ssrf";
import {
  buildCardObjectKey,
  FILES_UPLOAD_MAX_BYTES,
  filesUserKeyRoot,
} from "@teak/shared/files/storage";
import { Data, Effect } from "effect";
import { type AiGateReader, createAiGateReader } from "../../ai/aiGate";
import { createDohResolver } from "../../dns";
import {
  createContainerPinnedFetch,
  createContainerStreamingFetch,
} from "../../media/pinnedHop";
import type { WorkflowOriginParams } from "../../protocol";
import { type Backend, createBackend } from "../backend";
import { supersededReason } from "../errors";
import { type FilesOpRunner, filesOp } from "../filesOps";
import type { BackgroundEnv } from "../runtime";
import { effectful, type StepCallFailed } from "../step";
import { EPISODE_DOWNLOAD_TIMEOUT_MS } from "./podcastAudio";
import { PODCAST_LOOKUP_MAX_BYTES } from "./podcastFeed/resolveEnclosure";
import type { HeldWrite, LoadedCard } from "./vault/rpc";

export interface CardProcessingDeps {
  aiGate: AiGateReader;
  backend: Backend;
  /** Runs an op in process, as an Effect. */
  filesOp: FilesOpRunner;
  pinnedFetch: PinnedFetch;
  podcastFetch: { episode: PinnedFetch; feed: PinnedFetch };
  resolveDns: DnsResolver;
}

export const createCardProcessingDeps = (
  env: BackgroundEnv,
  origin: WorkflowOriginParams,
  overrides: Partial<CardProcessingDeps> = {}
): CardProcessingDeps => {
  const backend = overrides.backend ?? createBackend(env, origin);
  return {
    aiGate: overrides.aiGate ?? createAiGateReader(env),
    backend,
    filesOp: overrides.filesOp ?? ((spec) => filesOp(env, spec)),
    pinnedFetch: overrides.pinnedFetch ?? createContainerPinnedFetch(env),
    podcastFetch: overrides.podcastFetch ?? {
      episode: createContainerStreamingFetch(env, {
        maxBytes: FILES_UPLOAD_MAX_BYTES,
        timeoutMs: EPISODE_DOWNLOAD_TIMEOUT_MS,
      }),
      feed: createContainerPinnedFetch(env, {
        maxBytes: PODCAST_LOOKUP_MAX_BYTES,
      }),
    },
    resolveDns: overrides.resolveDns ?? createDohResolver(),
  };
};

export interface CardJob {
  cardId: Id<"cards">;
  deps: CardProcessingDeps;
  env: BackgroundEnv;
  /** The vault the run reads and writes. */
  origin: WorkflowOriginParams;
  refresh?: boolean;
  rev: number;
}

export type CardDoc = Doc<"cards">;

export type {
  HeldWrite,
  LoadedCard,
} from "./vault/rpc";

export const guardOf = (job: CardJob) => ({
  guard: { cardId: job.cardId, rev: job.rev },
});

/** The run's vault calls as Effects; every write checks the run's revision. */
export const cardWrites = (job: CardJob) =>
  effectful(job.deps.backend.cardProcessing(guardOf(job)));

/** The run's vault reads as Effects (no revision check). */
export const cardReads = (job: CardJob) =>
  effectful(job.deps.backend.cardProcessing());

export const loadCard = (job: CardJob) =>
  cardReads(job).getCardForProcessing({ cardId: job.cardId });

/** Step results stay small; a bigger write is made at once instead. */
export const HELD_WRITE_MAX_BYTES = 12 * 1024;

export const fitsHeld = (write: HeldWrite) =>
  new TextEncoder().encode(JSON.stringify(write)).byteLength <=
  HELD_WRITE_MAX_BYTES;

/**
 * The card, with `stages` marked in progress in the same call and
 * transaction, after the writes an earlier step held; null when the card is
 * gone. A newer run's revision still fails, as any guarded write does.
 */
export const loadAndMark = (
  job: CardJob,
  stages: CardRunStage[],
  held: readonly HeldWrite[] = []
): Effect.Effect<LoadedCard | null, StepCallFailed> =>
  cardWrites(job)
    .loadAndMark({ cardId: job.cardId, held, stages })
    .pipe(
      Effect.catchIf(
        (error) => supersededReason(error) === "card_missing",
        () => Effect.succeed(null)
      )
    );

export const markInProgress = (job: CardJob, stages: CardRunStage[]) =>
  cardWrites(job)
    .markStagesInProgress({ cardId: job.cardId, stages })
    .pipe(Effect.asVoid);

export const objectKey = (
  job: CardJob,
  loaded: LoadedCard,
  args: { cardId?: string; fileName?: string; objectId?: string; role: string }
): string =>
  buildCardObjectKey({
    envPrefix: loaded.keyPrefix,
    userId: job.origin.vault,
    ...args,
  });

export const isKeyInUserNamespace = (keyPrefix: string, key: string) =>
  key.startsWith(filesUserKeyRoot(keyPrefix));

/** The account refused new objects: it is being deleted. */
export class StorageWriteDenied extends Data.TaggedError("StorageWriteDenied")<{
  readonly message: "account_storage_write_denied";
}> {}

export const ensureObjectOwnership = (
  job: CardJob,
  userId: string,
  key: string
) => ensureObjectsOwnership(job, userId, [key]);

/**
 * Registers the keys a step is about to upload, all in one call, before
 * any upload: an account being deleted refuses them, and deletion finds
 * every object registered here.
 */
export const ensureObjectsOwnership = Effect.fn(function* (
  job: CardJob,
  userId: string,
  keys: readonly string[]
) {
  if (keys.length === 0) {
    return;
  }
  const registered = yield* cardWrites(job).registerObjects({ keys, userId });
  if (!registered) {
    return yield* new StorageWriteDenied({
      message: "account_storage_write_denied",
    });
  }
});

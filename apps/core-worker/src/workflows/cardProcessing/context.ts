import type { CardRunStage } from "@teak/shared/files/cardProcessing";
import type { DnsResolver, PinnedFetch } from "@teak/shared/files/ssrf";
import {
  buildCardObjectKey,
  FILES_UPLOAD_MAX_BYTES,
  filesUserKeyRoot,
} from "@teak/shared/files/storage";
import type { Doc, Id } from "@teak/shared/model";
import { type AiGateReader, createAiGateReader } from "../../ai/aiGate";
import { createDohResolver } from "../../dns";
import {
  createContainerPinnedFetch,
  createContainerStreamingFetch,
} from "../../media/pinnedHop";
import type { FilesOp, FilesOpResult } from "../../ops";
import type { FilesOpOutcome, WorkflowOriginParams } from "../../protocol";
import { type Backend, createBackend } from "../backend";
import { supersededReason } from "../errors";
import { type FilesOpCall, type FilesOpRunner, filesOp } from "../filesOps";
import type { BackgroundEnv } from "../runtime";
import { runInWorkflow } from "../step";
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

/**
 * Runs the job's op from a Promise step body: resolves with its outcome or
 * rejects with the op's own error (a FilesOpError, or what its report threw).
 */
export const runFilesOp = <Op extends FilesOp>(
  job: Pick<CardJob, "deps" | "env">,
  spec: FilesOpCall<Op>
): Promise<FilesOpOutcome<FilesOpResult<Op>>> =>
  runInWorkflow(job.env, job.deps.filesOp(spec));

export type {
  HeldWrite,
  LoadedCard,
} from "./vault/rpc";

export const guardOf = (job: CardJob) => ({
  guard: { cardId: job.cardId, rev: job.rev },
});

export const loadCard = (job: CardJob): Promise<LoadedCard | null> =>
  job.deps.backend
    .cardProcessing()
    .getCardForProcessing({ cardId: job.cardId });

/** Step results stay small; a bigger write is made at once instead. */
export const HELD_WRITE_MAX_BYTES = 12 * 1024;

export const fitsHeld = (write: HeldWrite) =>
  new TextEncoder().encode(JSON.stringify(write)).byteLength <=
  HELD_WRITE_MAX_BYTES;

/**
 * The card, with `stages` marked in progress in the same call and
 * transaction, after the writes an earlier step held; null when the card is
 * gone. A newer run's revision still throws, as any guarded write does.
 */
export const loadAndMark = async (
  job: CardJob,
  stages: CardRunStage[],
  held: readonly HeldWrite[] = []
): Promise<LoadedCard | null> => {
  try {
    return await job.deps.backend
      .cardProcessing(guardOf(job))
      .loadAndMark({ cardId: job.cardId, held, stages });
  } catch (error) {
    if (supersededReason(error) === "card_missing") {
      return null;
    }
    throw error;
  }
};

export const markInProgress = async (
  job: CardJob,
  stages: CardRunStage[]
): Promise<void> => {
  await job.deps.backend
    .cardProcessing(guardOf(job))
    .markStagesInProgress({ cardId: job.cardId, stages });
};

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

export const ensureObjectOwnership = async (
  job: CardJob,
  userId: string,
  key: string
): Promise<void> => {
  await ensureObjectsOwnership(job, userId, [key]);
};

/**
 * Registers the keys a step is about to upload, all in one call, before
 * any upload: an account being deleted refuses them, and deletion finds
 * every object registered here.
 */
export const ensureObjectsOwnership = async (
  job: CardJob,
  userId: string,
  keys: readonly string[]
): Promise<void> => {
  if (keys.length === 0) {
    return;
  }
  const registered = await job.deps.backend
    .cardProcessing(guardOf(job))
    .registerObjects({ keys, userId });
  if (!registered) {
    throw new Error("account_storage_write_denied");
  }
};

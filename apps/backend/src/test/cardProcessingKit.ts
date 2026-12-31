import { Effect } from "effect";
import { makeFetcher } from "../../fetcher/src/handler";
import { createAiGateReader } from "../ai/aiGate";
import { type FilesOp, type FilesOpResult, OpReportFailed } from "../ops/ops";
import {
  asFilesOpError,
  type FilesErrorCode,
  type FilesOpOutcome,
} from "../protocol";
import { createBackend } from "../workflows/backend";
import type {
  CardJob,
  CardProcessingDeps,
} from "../workflows/cardProcessing/context";
import type { FilesOpCall, FilesOpRunner } from "../workflows/filesOps";
import type { BackgroundEnv } from "../workflows/runtime";
import { runInWorkflow, type WorkflowServices } from "../workflows/step";
import {
  createFakeVault,
  type FakeHandler,
  FakeVaultError,
  fakeVaultEnv,
  fakeVaults,
  TEST_VAULT,
  type VaultBinding,
} from "./fakeVault";

export const runStep = <A, E>(effect: Effect.Effect<A, E, WorkflowServices>) =>
  runInWorkflow({}, effect);

export const CARD_ID = "k57card0000000000000000000000001";
export const USER_ID = TEST_VAULT;

export type FakeCard = Record<string, unknown> & {
  id: string;
  processingRev?: number;
  processingStatus?: Record<string, Record<string, unknown>>;
  type: string;
};

export const makeCard = (fields: Partial<FakeCard> = {}): FakeCard => ({
  creationTime: Date.now() - 5000,
  id: CARD_ID,
  content: "",
  createdAt: Date.now() - 5000,
  processingRev: 1,
  processingStatus: {
    categorize: { status: "completed" },
    classify: { status: "pending" },
    metadata: { status: "pending" },
    renderables: { status: "completed" },
  },
  type: "text",
  ...fields,
});

const merge = (card: FakeCard, stages: Record<string, unknown> | undefined) => {
  card.processingStatus = {
    ...(card.processingStatus ?? {}),
    ...((stages ?? {}) as FakeCard["processingStatus"]),
  };
};

export const createCardVault = (
  card: FakeCard | null,
  handlers: Record<string, FakeHandler> = {}
) => {
  const stageWrites: { stage: string; status: string }[] = [];
  const record = (stages: Record<string, unknown> | undefined) => {
    for (const [stage, value] of Object.entries(stages ?? {})) {
      stageWrites.push({
        stage,
        status: String((value as { status?: unknown }).status),
      });
    }
  };
  const write =
    (name: string, fn: FakeHandler): FakeHandler =>
    (args, request) => {
      if (!card) {
        throw new FakeVaultError("card_missing", "card_missing");
      }
      if (request.guard && request.guard.rev !== (card.processingRev ?? 0)) {
        throw new FakeVaultError(
          `stale revision for ${name}`,
          "stale_processing_revision"
        );
      }
      return fn(args, request);
    };
  const base: Record<string, FakeHandler> = {
    updateCardProcessing: write("updateCardProcessing", (args) => {
      const stages = Object.fromEntries(
        Object.entries(args.processingStatus as Record<string, unknown>).filter(
          ([stage]) =>
            !args.onlyIfInProgress ||
            card?.processingStatus?.[stage]?.status === "in_progress"
        )
      );
      if (args.onlyIfInProgress && Object.keys(stages).length === 0) {
        return false;
      }
      record(stages);
      merge(card as FakeCard, stages);
      return true;
    }),
    markArticleStage: write("markArticleStage", (args) => {
      const stages = {
        article: {
          status: args.status,
          ...(args.reason ? { error: args.reason } : {}),
        },
      };
      record(stages);
      merge(card as FakeCard, stages);
      return true;
    }),
    recordNoArticle: write("recordNoArticle", () => {
      const stages = { article: { status: "completed" } };
      record(stages);
      merge(card as FakeCard, stages);
      Object.assign(card as FakeCard, {
        article: { extractedAt: Date.now(), status: "none" },
      });
      return true;
    }),
    saveArticleSummary: write("saveArticleSummary", (args) => {
      Object.assign(card as FakeCard, { aiSummary: args.aiSummary });
      return true;
    }),
    saveArticleText: write("saveArticleText", (args) => {
      const stages = { article: { status: "completed" } };
      record(stages);
      merge(card as FakeCard, stages);
      const article = args.article as Record<string, unknown>;
      Object.assign(card as FakeCard, {
        article: {
          ...article,
          extractedAt: Date.now(),
          readingMinutes: 1,
          status: "ready",
          textKey: args.textKey,
        },
        documentTextKey: args.textKey,
        hasExtractedText: true,
      });
      return true;
    }),
    saveDocumentText: write("saveDocumentText", (args) => {
      Object.assign(card as FakeCard, {
        documentTextKey: args.key,
        hasExtractedText: true,
      });
      return true;
    }),
    getCardForProcessing: () => (card ? { card, keyPrefix: "" } : null),
    markStagesInProgress: write("markStagesInProgress", (args) => {
      const stages = Object.fromEntries(
        (args.stages as string[]).map((stage) => [
          stage,
          { status: "in_progress" },
        ])
      );
      record(stages);
      merge(card as FakeCard, stages);
      return true;
    }),
    getCardForLinkFetch: () =>
      card
        ? {
            keyPrefix: "",
            processingStatus: card.processingStatus?.classify
              ? { classify: { status: card.processingStatus.classify.status } }
              : undefined,
            type: card.type,
            url: card.url,
            userId: USER_ID,
          }
        : null,
    getCardForScreenshot: () =>
      card
        ? {
            ...((card.pageArchive as { kind?: string } | undefined)?.kind ===
            "full"
              ? {
                  archiveKey: (card.pageArchive as { storageKey: string })
                    .storageKey,
                }
              : {}),
            metadata: (card.metadata as Record<string, unknown> | undefined)
              ?.linkPreview
              ? {
                  linkPreview: (card.metadata as { linkPreview: unknown })
                    .linkPreview,
                }
              : undefined,
            type: card.type,
            url: card.url,
            userId: USER_ID,
          }
        : null,
    updateCardMetadata: write("updateCardMetadata", (args) => {
      const previous = (
        (card as FakeCard).metadata as
          { linkPreview?: { status?: string } } | undefined
      )?.linkPreview;
      if (
        args.refresh === true &&
        args.status === "failed" &&
        previous?.status === "success"
      ) {
        Object.assign(card as FakeCard, { metadataStatus: "completed" });
        return null;
      }
      Object.assign(card as FakeCard, {
        metadata: {
          ...((card as FakeCard).metadata as object),
          linkPreview: args.linkPreview,
        },
        metadataStatus: args.status,
      });
      return null;
    }),
    updateCardScreenshot: write("updateCardScreenshot", (args) => {
      const metadata = (card as FakeCard).metadata as
        { linkPreview?: object } | undefined;
      Object.assign(card as FakeCard, {
        metadata: {
          ...metadata,
          linkPreview: {
            ...metadata?.linkPreview,
            screenshotStorageKey: args.screenshotStorageKey,
          },
        },
      });
      return null;
    }),
    updateCardPreviewImage: write("updateCardPreviewImage", (args) => {
      const metadata = (card as FakeCard).metadata as
        | {
            linkPreview?: {
              imageStorageKey?: string;
              imageUrl?: string;
              status?: string;
            };
          }
        | undefined;
      const preview = metadata?.linkPreview;
      if (
        preview?.status !== "success" ||
        preview.imageUrl !== args.imageUrl ||
        preview.imageStorageKey
      ) {
        return false;
      }
      const { cardId: _cardId, imageUrl: _imageUrl, ...image } = args;
      Object.assign(card as FakeCard, {
        metadata: { ...metadata, linkPreview: { ...preview, ...image } },
      });
      return true;
    }),
    registerObject: write("registerObject", () => true),
    markPageArchiveStage: write("markPageArchiveStage", (args) => {
      const stages = {
        archive: {
          status: args.status,
          ...(args.reason ? { error: args.reason } : {}),
        },
      };
      record(stages);
      merge(card as FakeCard, stages);
      return true;
    }),
    recordPageArchive: write("recordPageArchive", (args) => {
      const stages = { archive: { status: "completed" } };
      record(stages);
      merge(card as FakeCard, stages);
      const target = card as FakeCard;
      target.pageArchive = args.archive;
      if (
        args.snapshotKey !== undefined &&
        target.pendingPageSnapshotKey === args.snapshotKey
      ) {
        target.pendingPageSnapshotKey = undefined;
        target.pendingPageSnapshotAt = undefined;
      }
      return true;
    }),
    completeDispatch: () => null,
    updateCardAI: write("updateCardAI", (args) => {
      const { cardId: _cardId, processingStatus, ...fields } = args;
      record(processingStatus as Record<string, unknown>);
      merge(card as FakeCard, processingStatus as Record<string, unknown>);
      Object.assign(card as FakeCard, fields);
      if (typeof fields.aiTranscript === "string") {
        Object.assign(card as FakeCard, {
          aiTranscriptCharCount: fields.aiTranscript.length,
        });
      }
      return true;
    }),
    updateCardColors: write("updateCardColors", (args) => {
      Object.assign(card as FakeCard, { colors: args.colors });
      return null;
    }),
    updateCategorization: write("updateCategorization", (args) => {
      record({ categorize: { status: "completed" } });
      merge(card as FakeCard, { categorize: { status: "completed" } });
      Object.assign(card as FakeCard, {
        metadata: {
          ...((card as FakeCard).metadata as object),
          linkCategory: args.metadata,
        },
      });
      return null;
    }),
    recordClassification: write("recordClassification", (args) => {
      const stages: Record<string, unknown> = {
        classify: { confidence: args.confidence, status: "completed" },
      };
      if (typeof args.type === "string") {
        (card as FakeCard).type = args.type;
        stages.categorize = {
          status: args.type === "link" ? "pending" : "completed",
        };
        stages.metadata = { status: "pending" };
        stages.renderables = {
          status: ["image", "video", "document"].includes(args.type)
            ? "pending"
            : "completed",
        };
        if (args.type === "link") {
          (card as FakeCard).metadataStatus = "pending";
        }
      }
      record(stages);
      merge(card as FakeCard, stages);
      return null;
    }),
    takePodcastTranscriptSlot: () => true,
    trackPodcastAudio: write("trackPodcastAudio", (args) => {
      const keys = (
        ((card as FakeCard).workflowArtifactKeys as string[] | undefined) ?? []
      ).filter((key) => key !== args.key);
      (card as FakeCard).workflowArtifactKeys = args.stored
        ? [...keys, args.key as string]
        : keys;
      return true;
    }),
    markCardRenderablesFailed: write("markCardRenderablesFailed", (args) => {
      const stages = {
        renderables: { error: args.error, status: "failed" },
      };
      record(stages);
      merge(card as FakeCard, stages);
      return null;
    }),
    updateCardFileMetadata: write("updateCardFileMetadata", (args) => {
      const target = card as FakeCard;
      const { height, width } = args as { height: number; width: number };
      target.fileMetadata = {
        ...(target.fileMetadata as object),
        height,
        width,
      };
      return null;
    }),
    updateCardFilePreview: write("updateCardFilePreview", () => null),
    updateCardMediaFacts: write("updateCardMediaFacts", () => null),
    updateCardThumbnail: write("updateCardThumbnail", (args) => {
      Object.assign(card as FakeCard, { thumbnailKey: args.thumbnailKey });
      return null;
    }),
  };
  const fake = createFakeVault({ ...base, ...handlers });
  return { ...fake, stageWrites };
};

export type OpAnswer =
  | { data: unknown }
  | { declined: FilesErrorCode; message?: string }
  | { throws: Error };

/** What a files op that threw `cause` fails with. */
const opFailed = (cause: unknown) =>
  asFilesOpError(cause) ?? new OpReportFailed({ cause });

export const createFakeOps = (
  answers: Partial<
    Record<FilesOp, OpAnswer | ((params: Record<string, unknown>) => OpAnswer)>
  >
) => {
  const calls: { op: FilesOp; params: Record<string, unknown> }[] = [];
  const ops: FilesOpRunner = <Op extends FilesOp>(spec: FilesOpCall<Op>) =>
    Effect.try({
      try: (): FilesOpOutcome<FilesOpResult<Op>> => {
        const params = spec.params as unknown as Record<string, unknown>;
        calls.push({ op: spec.op, params });
        const entry = answers[spec.op];
        if (!entry) {
          throw new Error(`fake ops: no answer for ${spec.op}`);
        }
        const answer: OpAnswer =
          typeof entry === "function" ? entry(params) : entry;
        if ("throws" in answer) {
          throw answer.throws;
        }
        if ("declined" in answer) {
          return {
            code: answer.declined,
            kind: "declined",
            message: answer.message ?? answer.declined,
          };
        }
        return { data: answer.data as FilesOpResult<Op>, kind: "ok" };
      },
      catch: opFailed,
    });
  return { calls, ops, opsCalled: () => calls.map((call) => call.op) };
};

export const textMetadataAnswer = (
  tags: string[] = ["design", "notes"],
  summary = "A short summary"
): OpAnswer => ({
  data: {
    summary,
    tags,
    usage: { inputTokens: 120, outputTokens: 30 },
    validationRetryCount: 0,
  },
});

export const createMemoryBucket = () => {
  const objects = new Map<string, string>();
  const bucket = {
    get: (key: string) =>
      Effect.runPromise(
        Effect.sync(() => {
          const value = objects.get(key);
          if (!objects.has(key)) {
            return null;
          }
          const bytes = new TextEncoder().encode(value);
          return {
            arrayBuffer: () => Effect.runPromise(Effect.succeed(bytes.buffer)),
            body: new Response(bytes).body,
            size: bytes.byteLength,
          };
        })
      ),
    put: (key: string, value: string) =>
      Effect.runPromise(
        Effect.sync(() => {
          objects.set(key, value);
          return { key };
        })
      ),
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
};

export const testEnv = (fields: Partial<BackgroundEnv> = {}): BackgroundEnv =>
  ({
    ...fakeVaultEnv,
    BUCKET: createMemoryBucket().bucket,
    ...fields,
  }) as BackgroundEnv;

const unexpectedRequest = () =>
  Effect.runPromise(Effect.die(new Error("unexpected network request")));

export const noNetwork = {
  pinnedFetch: unexpectedRequest,
  podcastFetch: { episode: unexpectedRequest, feed: unexpectedRequest },
  resolveDns: () => Effect.runPromise(Effect.succeed(["93.184.216.34"])),
} satisfies Pick<
  CardProcessingDeps,
  "pinnedFetch" | "podcastFetch" | "resolveDns"
>;

export const testDeps = (
  env: BackgroundEnv,
  binding: VaultBinding,
  ops: FilesOpRunner,
  extra: Partial<CardProcessingDeps> = {}
): CardProcessingDeps => {
  const backend =
    extra.backend ??
    createBackend({ USER_VAULT: fakeVaults(binding) }, { vault: TEST_VAULT });
  return {
    aiGate: createAiGateReader(env),
    backend,
    filesOp: ops,
    ...noNetwork,
    ...extra,
  };
};

export const testJob = (
  env: BackgroundEnv,
  deps: CardProcessingDeps,
  rev = 1
): CardJob => ({
  cardId: CARD_ID as CardJob["cardId"],
  deps,
  env,
  origin: { vault: TEST_VAULT },
  rev,
});

export const createContainerNetwork = (
  route: (url: string, init: RequestInit) => Response | undefined
) => {
  const requests: { addresses: string[]; url: string }[] = [];
  const handle = makeFetcher({
    pinnedFetch: (url, addresses, init) =>
      Effect.runPromise(
        Effect.sync(() => {
          requests.push({ addresses, url });
          return route(url, init) ?? new Response("Not found", { status: 404 });
        })
      ),
    resolveDns: () =>
      Effect.runPromise(
        Effect.die(new Error("a hop never resolves names in the Container"))
      ),
  });
  const namespace = {
    get: () => ({
      fetch: (request: Request) => Effect.runPromise(handle(request)),
    }),
    idFromName: (name: string) => name,
  } as unknown as DurableObjectNamespace;
  return {
    env: { LINK_FETCHER: namespace, LINK_FETCHER_INSTANCES: "1" },
    requests,
  };
};

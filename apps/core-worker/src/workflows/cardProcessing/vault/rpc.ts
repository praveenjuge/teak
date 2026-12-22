import { RpcTarget } from "cloudflare:workers";
import type { CardRunStage } from "@teak/shared/files/cardProcessing";
import { stageCompleted } from "@teak/shared/processingStatus";
import { Effect } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import {
  guarded,
  inVault,
  type VaultCall,
} from "../../../backend/background/vaultCall";
import { updateCardAI, updateCardColors } from "./aiMetadata";
import {
  markArticleStage,
  recordNoArticle,
  saveArticleSummary,
  saveArticleText,
} from "./articleText";
import { saveDocumentText } from "./documentText";
import {
  getCardForLinkFetch,
  getCardForScreenshot,
  updateCardMetadata,
  updateCardPreviewImage,
  updateCardScreenshot,
} from "./linkMetadata";
import { registerOwnedObject } from "./ownership";
import {
  getCardForProcessing,
  markStagesInProgress,
  updateCardProcessing,
} from "./processingRpc";
import {
  markCardRenderablesFailed,
  updateCardFileMetadata,
  updateCardFilePreview,
  updateCardMediaFacts,
  updateCardThumbnail,
} from "./renderables";
import {
  markPageArchiveStage,
  recordClassification,
  recordPageArchive,
  takeArxivSlot,
  takePodcastTranscriptSlot,
  trackPodcastAudio,
  updateCategorization,
} from "./steps";

export type { LoadedCard } from "./processingRpc";

type ArgsOf<F> = F extends (ctx: never, args: infer A) => unknown ? A : never;

export type UpdateCardMetadataArgs = ArgsOf<typeof updateCardMetadata>;
export type UpdateCategorizationArgs = ArgsOf<typeof updateCategorization>;
export type UpdateCardAiArgs = ArgsOf<typeof updateCardAI>;

/**
 * A write a step hands to the next step instead of making its own call: the
 * next step makes it first thing, in the call that reads the card, so the
 * card reads it back. Kept in the step's result, so a replay still has it.
 */
export type HeldWrite =
  | { args: UpdateCardMetadataArgs; kind: "link_metadata" }
  | { args: UpdateCategorizationArgs; kind: "categorization" };

export class CardProcessingVault extends RpcTarget {
  readonly #call: VaultCall;

  constructor(call: VaultCall) {
    super();
    this.#call = call;
  }

  getCardForProcessing(args: { cardId: string }) {
    return inVault(this.#call, (ctx) => getCardForProcessing(ctx, args));
  }

  loadAndMark({
    cardId,
    held,
    stages,
  }: {
    cardId: string;
    held: readonly HeldWrite[];
    stages: readonly CardRunStage[];
  }) {
    return guarded(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        for (const write of held) {
          if (write.kind === "link_metadata") {
            yield* updateCardMetadata(ctx, write.args);
          } else {
            yield* updateCategorization(ctx, write.args);
          }
        }
        const loaded = yield* getCardForProcessing(ctx, { cardId });
        if (stages.length > 0) {
          yield* markStagesInProgress(ctx, { cardId, stages });
        }
        return loaded;
      })
    );
  }

  markStagesInProgress(args: ArgsOf<typeof markStagesInProgress>) {
    return guarded(this.#call, (ctx) => markStagesInProgress(ctx, args));
  }

  updateCardProcessing(args: ArgsOf<typeof updateCardProcessing>) {
    return guarded(this.#call, (ctx) => updateCardProcessing(ctx, args));
  }

  registerObjects({
    keys,
    userId,
  }: {
    keys: readonly string[];
    userId: string;
  }) {
    return inVault(
      this.#call,
      (ctx, registered: boolean) =>
        Effect.succeed(registered && !ctx.account.closed),
      { prepare: (bg) => registerKeys(bg, keys, userId) }
    );
  }

  getCardForLinkFetch(args: { cardId: string }) {
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        return {
          card: yield* getCardForLinkFetch(ctx, args),
          loaded: yield* getCardForProcessing(ctx, args),
        };
      })
    );
  }

  updateCardMetadata(args: UpdateCardMetadataArgs) {
    return guarded(this.#call, (ctx) => updateCardMetadata(ctx, args));
  }

  startScreenshot({ cardId }: { cardId: string }) {
    return guarded(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        yield* markStagesInProgress(ctx, { cardId, stages: ["screenshot"] });
        return {
          card: yield* getCardForScreenshot(ctx, { cardId }),
          loaded: yield* getCardForProcessing(ctx, { cardId }),
        };
      })
    );
  }

  saveScreenshot(args: ArgsOf<typeof updateCardScreenshot>) {
    return guarded(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        yield* updateCardScreenshot(ctx, args);
        return yield* updateCardProcessing(ctx, {
          cardId: args.cardId,
          processingStatus: { screenshot: stageCompleted(ctx.now) },
        });
      })
    );
  }

  updateCardPreviewImage(args: ArgsOf<typeof updateCardPreviewImage>) {
    return guarded(this.#call, (ctx) => updateCardPreviewImage(ctx, args));
  }

  updateCategorization(args: UpdateCategorizationArgs) {
    return guarded(this.#call, (ctx) => updateCategorization(ctx, args));
  }

  startPageArchive({
    cardId,
    key,
    userId,
  }: {
    cardId: string;
    key: string;
    userId: string;
  }) {
    return guarded(
      this.#call,
      Effect.fnUntraced(function* (ctx, registered: boolean) {
        yield* markPageArchiveStage(ctx, { cardId, status: "in_progress" });
        return registered && !ctx.account.closed;
      }),
      { prepare: (bg) => registerKeys(bg, [key], userId) }
    );
  }

  markPageArchiveStage(args: ArgsOf<typeof markPageArchiveStage>) {
    return guarded(this.#call, (ctx) => markPageArchiveStage(ctx, args));
  }

  recordPageArchive(args: ArgsOf<typeof recordPageArchive>) {
    return guarded(this.#call, (ctx) => recordPageArchive(ctx, args));
  }

  saveArticleText(args: ArgsOf<typeof saveArticleText>) {
    return guarded(this.#call, (ctx) => saveArticleText(ctx, args));
  }

  recordNoArticle(args: ArgsOf<typeof recordNoArticle>) {
    return guarded(this.#call, (ctx) => recordNoArticle(ctx, args));
  }

  markArticleStage(args: ArgsOf<typeof markArticleStage>) {
    return guarded(this.#call, (ctx) => markArticleStage(ctx, args));
  }

  saveArticleSummary(args: ArgsOf<typeof saveArticleSummary>) {
    return guarded(this.#call, (ctx) => saveArticleSummary(ctx, args));
  }

  saveDocumentText(args: ArgsOf<typeof saveDocumentText>) {
    return guarded(this.#call, (ctx) => saveDocumentText(ctx, args));
  }

  updateCardAI(args: UpdateCardAiArgs) {
    return guarded(this.#call, (ctx) => updateCardAI(ctx, args));
  }

  updateCardColors(args: ArgsOf<typeof updateCardColors>) {
    return guarded(this.#call, (ctx) => updateCardColors(ctx, args));
  }

  recordClassification(args: ArgsOf<typeof recordClassification>) {
    return guarded(this.#call, (ctx) => recordClassification(ctx, args));
  }

  markCardRenderablesFailed(args: ArgsOf<typeof markCardRenderablesFailed>) {
    return guarded(this.#call, (ctx) => markCardRenderablesFailed(ctx, args));
  }

  /** An image's size and EXIF, with its colors when given, in one write. */
  updateCardFileMetadata(args: ArgsOf<typeof updateCardFileMetadata>) {
    return guarded(this.#call, (ctx) => updateCardFileMetadata(ctx, args));
  }

  updateCardMediaFacts(args: ArgsOf<typeof updateCardMediaFacts>) {
    return guarded(this.#call, (ctx) => updateCardMediaFacts(ctx, args));
  }

  updateCardFilePreview(args: ArgsOf<typeof updateCardFilePreview>) {
    return guarded(this.#call, (ctx) => updateCardFilePreview(ctx, args));
  }

  updateCardThumbnail(args: ArgsOf<typeof updateCardThumbnail>) {
    return guarded(this.#call, (ctx) => updateCardThumbnail(ctx, args));
  }

  takeArxivSlot() {
    return inVault(this.#call, (ctx) => takeArxivSlot(ctx));
  }

  takePodcastTranscriptSlot(args: { userId: string }) {
    return inVault(this.#call, (ctx) => takePodcastTranscriptSlot(ctx, args));
  }

  trackPodcastAudio(args: ArgsOf<typeof trackPodcastAudio>) {
    return inVault(this.#call, (ctx) => trackPodcastAudio(ctx, args), {
      guarded: args.stored !== false,
    });
  }
}

/** Registers each key in D1 before the transaction; false once one is refused. */
const registerKeys = (
  bg: Parameters<typeof registerOwnedObject>[0],
  keys: readonly string[],
  userId: string
): Promise<boolean> =>
  runRejectingAsThrown(
    Effect.gen(function* () {
      for (const key of new Set(keys)) {
        if (!(yield* registerOwnedObject(bg, { key, userId }))) {
          return false;
        }
      }
      return true;
    })
  );

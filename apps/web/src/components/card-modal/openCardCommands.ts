import type { V1Body } from "@teak/api/operations";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { toThumbnailMimeType } from "@teak/shared/files/thumbnails";
import { CARD_PARAM } from "@teak/shared/web/webRoutes";
import { Clock, Data, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as UiSchema from "effect/ui/UiSchema";
import { toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS } from "@/constants/toast";
import { appCall } from "@/lib/appApi";
import { v1Mutation } from "@/lib/appQueries";
import { appSearchParams } from "@/lib/appSearch";
import { detached, writer } from "@/lib/appStore/ui";
import { isCardLimitError } from "@/lib/cardErrors";
import { recordCardOpened, updateCardField } from "@/lib/cardMutations";
import { CardRunners, type RunnableCardActionId } from "@/lib/cardRunner";
import { OpenedCard } from "@/lib/cardSchema";
import { CopyText } from "@/lib/clipboardCommand";
import { currentTranslations } from "@/lib/i18n";
import { linkThumbnailErrorMessage } from "@/lib/linkThumbnail";
import { locationNow, openerIn } from "@/lib/routerAtom";
import { runAppCommand } from "@/lib/runAppCommand";
import { fire } from "@/lib/scoped";
import { translateErrorKey } from "@/lib/serverErrors";
import { ShowError } from "@/lib/toastCommand";
import { upgradePrompts } from "@/lib/upgradePrompts";
import { putUpload } from "@/lib/upload/pipeline";
import { refusalOf } from "@/lib/v1Errors";
import { CopyCard, OpenCardLink, RefreshCard } from "../cards/cardItemCommands";
import { TextUpdate } from "./cardEdits";
import { saveAnswered } from "./refusedEdits";

export const RunnableAction = Schema.Literals([
  "archive",
  "deleteForever",
  "done",
  "favorite",
  "moveToTrash",
  "pin",
  "restore",
]) satisfies Schema.Schema<RunnableCardActionId>;

/** What the open card's commands tell it. */
export const outcomes = {
  ActionRan: {
    action: RunnableAction,
    cardId: Schema.String,
    happened: Schema.Boolean,
  },
  Downloaded: {},
  ImageChanged: {},
  ImageShown: { previewUrl: Schema.String },
  SavedPdf: { cardId: Schema.String },
  SentEdits: {
    cardId: Schema.String,
    failed: Schema.Boolean,
    /** The opening that is left once they are saved, if one is. */
    leaving: Schema.NullOr(Schema.Finite),
    /** What the server didn't take, which is still to be saved. */
    refused: Schema.Array(TextUpdate),
    sent: Schema.Array(TextUpdate),
  },
};
const Outcome = UiSchema.TaggedEnum(outcomes);

/** Opens a card: the screen's own way, for a notification's button. */
export type OpenCardById = (cardId: string) => void;
export const OpenCardById = Schema.declare(
  (value: unknown): value is OpenCardById => typeof value === "function"
);

const withCardId = { cardId: Schema.String };

/**
 * Sends a card's edits, each on its own, so one refused keeps the others. They
 * join the queue of writes together: one held back for the answer to another
 * could land after a newer edit, and undo it. What is refused is kept, and
 * once its card has closed the notification leads back to it.
 */
export const sendEdits = Effect.gen(function* () {
  const save = yield* writer(updateCardField);
  const words = yield* currentTranslations;
  const registry = yield* AtomRegistry.AtomRegistry;
  const openCard = (cardId: string) =>
    fire(
      Effect.provideService(
        runAppCommand({ cardId, kind: "card" }),
        AtomRegistry.AtomRegistry,
        registry
      )
    );
  return (cardId: string, updates: readonly TextUpdate[]) =>
    Effect.gen(function* () {
      const sent: TextUpdate[] = [];
      const refused: TextUpdate[] = [];
      const errors: unknown[] = [];
      yield* Effect.forEach(
        updates,
        (update) =>
          Effect.match(save({ cardId, ...update }), {
            onFailure: (error) => {
              errors.push(error);
              // A card deleted for good has nowhere to keep it.
              if (refusalOf(error)?.status !== 404) {
                refused.push(update);
              }
            },
            onSuccess: () => {
              sent.push(update);
            },
          }),
        { concurrency: "unbounded", discard: true }
      );
      yield* Effect.provideService(
        saveAnswered(cardId, updates, refused),
        AtomRegistry.AtomRegistry,
        registry
      );
      if (errors.length > 0) {
        for (const error of errors) {
          captureClientException(error, { operation: "card.update" });
        }
        const { t } = words();
        const closed =
          appSearchParams(locationNow(registry).search).get(CARD_PARAM) !==
          cardId;
        toast.error(t("hooks.cardActions")("failed.saveChanges"), {
          ...(closed && refused.length > 0
            ? {
                ...MANUAL_CLOSE_TOAST_OPTIONS,
                action: {
                  label: t("forms.addCard")("open"),
                  onClick: () => openCard(cardId),
                },
              }
            : {}),
        });
      }
      return { failed: errors.length > 0, refused, sent };
    }).pipe(detached);
});

export class SendEdits extends Command.Service<SendEdits>()("card/SendEdits", {
  args: {
    ...withCardId,
    leaving: Schema.NullOr(Schema.Finite),
    updates: Schema.Array(TextUpdate),
  },
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      sendEdits,
      (send) =>
        ({ cardId, leaving, updates }) =>
          Effect.map(send(cardId, updates), (result) =>
            Outcome.SentEdits({ cardId, leaving, ...result })
          )
    )
  );
}

/** Notes that the card was opened, for the order of the library. */
export class TellOpened extends Command.Service<TellOpened>()(
  "card/TellOpened",
  { args: { card: OpenedCard } }
) {
  static readonly layer = this.toLayer(
    Effect.map(writer(recordCardOpened), (record) => ({ card }) => {
      captureEvent("card_opened", { card_type: card.type, surface: "web" });
      return Effect.ignore(record({ params: { cardId: card.id } }));
    })
  );
}

export class TellBacklinkOpened extends Command.Service<TellBacklinkOpened>()(
  "card/TellBacklinkOpened",
  { args: {} }
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      captureEvent("card_backlink_opened");
    })
  );
}

export class RunAction extends Command.Service<RunAction>()("card/RunAction", {
  args: { action: RunnableAction, card: OpenedCard },
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardRunners,
      (runner) =>
        ({ action, card }) =>
          Effect.map(detached(runner.run(action, card, "dialog")), (happened) =>
            Outcome.ActionRan({ action, cardId: card.id, happened })
          )
    )
  ).pipe(Layer.provide(CardRunners.layer));
}

class NoDownload extends Data.TaggedError("NoDownload") {
  override readonly message = "This file isn't available to download";
}

export class Download extends Command.Service<Download>()("card/Download", {
  args: withCardId,
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) =>
        ({ cardId }) =>
          // The signed URL asks the files host for `attachment` under the file's
          // name, so the browser streams it to disk instead of this page holding
          // the whole file in memory first.
          appCall("getCardFileUrl", { params: { cardId } }).pipe(
            Effect.flatMap(({ url }) =>
              url ? Effect.succeed(url) : Effect.fail(new NoDownload())
            ),
            Effect.match({
              onFailure: (error) => {
                captureClientException(error, { operation: "card.download" });
                toast.error(
                  words().t("hooks.cardActions")("failed.downloadFile")
                );
              },
              onSuccess: (downloadUrl) => {
                const link = document.createElement("a");
                link.href = downloadUrl;
                link.rel = "noopener";
                document.body.appendChild(link);
                link.click();
                link.remove();
              },
            }),
            detached,
            Effect.as(Outcome.Downloaded())
          )
    )
  );
}

/** Saves the PDF that a link points to as a card of its own. */
export class SavePdf extends Command.Service<SavePdf>()("card/SavePdf", {
  args: { ...withCardId, open: Schema.NullOr(OpenCardById) },
  success: Outcome,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const save = yield* writer(v1Mutation("saveCardPdf", { ordered: false }));
      const words = yield* currentTranslations;
      const registry = yield* AtomRegistry.AtomRegistry;
      const refusal = (error: unknown) => {
        const t = words().t("hooks.savePdf");
        const errors = words().t("errors");
        switch (refusalOf(error)?.code) {
          case "RATE_LIMITED":
            return translateErrorKey(errors, "pdfs.RATE_LIMITED");
          case "IN_PROGRESS":
            return translateErrorKey(errors, "pdfs.IN_PROGRESS");
          case "FILE_TOO_LARGE":
            return t("tooLarge");
          case "UNSUPPORTED_TYPE":
            return t("notPdf");
          default:
            return t("failed");
        }
      };
      return ({ cardId, open }) =>
        save({ params: { cardId } }).pipe(
          Effect.match({
            onFailure: (error) => {
              if (isCardLimitError(error)) {
                upgradePrompts(
                  words().t("forms.limits"),
                  openerIn(registry)
                ).showUpgradeToast();
              } else {
                toast.error(refusal(error));
              }
            },
            onSuccess: (saved) => {
              const t = words().t("hooks.savePdf");
              if (saved.created) {
                captureEvent("link_pdf_saved", { source: "panel" });
              }
              toast.success(saved.created ? t("saved") : t("alreadySaved"), {
                action: open
                  ? { label: t("open"), onClick: () => open(saved.cardId) }
                  : undefined,
              });
            },
          }),
          detached,
          Effect.as(Outcome.SavedPdf({ cardId }))
        );
    })
  );
}

const UNDO_MS = 4000;

/** Changes a link's picture, each time with a way to take it back. */
const changeImage = Effect.gen(function* () {
  const words = yield* currentTranslations;
  const undo = yield* writer(v1Mutation("undoCardThumbnail"));
  const refuse = (error: unknown) => {
    toast.error(
      linkThumbnailErrorMessage(
        error,
        words().t("errors"),
        words().t("lib.linkThumbnail")
      )
    );
  };
  const takeBack = (cardId: string, changeId: string) =>
    undo({ body: { changeId }, params: { cardId } }).pipe(
      Effect.match({
        onFailure: refuse,
        onSuccess: ({ status }) => {
          if (status === "expired") {
            toast.error(words().t("hooks.linkThumbnail")("undoExpired"));
          }
        },
      })
    );
  return (
    cardId: string,
    said: "replaced" | "reset",
    change: Effect.Effect<
      { changeId: string; undoUntil: number } | null,
      unknown
    >
  ) =>
    Effect.all([change, Clock.currentTimeMillis]).pipe(
      Effect.match({
        onFailure: refuse,
        onSuccess: ([made, now]) => {
          toast.success(words().t("hooks.linkThumbnail")(said), {
            action: made
              ? {
                  label: words().t("common")("undo"),
                  onClick: () => fire(takeBack(cardId, made.changeId)),
                }
              : undefined,
            duration: made ? Math.max(made.undoUntil - now, UNDO_MS) : UNDO_MS,
          });
        },
      }),
      detached,
      Effect.as(Outcome.ImageChanged())
    );
});

export const ImageSource = Schema.Literals(["drop", "paste", "pick"]);

export class ReplaceImage extends Command.Service<ReplaceImage>()(
  "card/ReplaceImage",
  {
    args: {
      ...withCardId,
      file: Schema.instanceOf(File),
      source: ImageSource,
    },
    stream: true,
    success: Outcome,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const change = yield* changeImage;
      const start = yield* writer(v1Mutation("createThumbnailUpload"));
      const set = yield* writer(
        v1Mutation("setCardThumbnail", { ordered: false })
      );
      return ({ cardId, file, source }) => {
        const mimeType = toThumbnailMimeType(file.type) ?? file.type;
        const params = { cardId };
        const upload = Effect.gen(function* () {
          const { fileKey, uploadUrl } = yield* start({
            body: {
              fileSize: file.size,
              mimeType: mimeType as V1Body<"createThumbnailUpload">["mimeType"],
            },
            params,
          });
          yield* putUpload(uploadUrl, file, mimeType).pipe(
            Effect.provide(FetchHttpClient.layer)
          );
          const { thumbnailChange } = yield* set({ body: { fileKey }, params });
          captureEvent("card_thumbnail_replaced", { source });
          return thumbnailChange;
        });
        return Stream.unwrap(
          Effect.map(
            Effect.acquireRelease(
              Effect.sync(() => URL.createObjectURL(file)),
              (url) => Effect.sync(() => URL.revokeObjectURL(url))
            ),
            (previewUrl) =>
              Stream.concat(
                Stream.succeed(Outcome.ImageShown({ previewUrl })),
                Stream.fromEffect(change(cardId, "replaced", upload))
              )
          )
        );
      };
    })
  );
}

export class ResetImage extends Command.Service<ResetImage>()(
  "card/ResetImage",
  { args: withCardId, success: Outcome }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const change = yield* changeImage;
      const reset = yield* writer(v1Mutation("resetCardThumbnail"));
      return ({ cardId }) =>
        change(
          cardId,
          "reset",
          Effect.map(reset({ params: { cardId } }), ({ thumbnailChange }) => {
            if (thumbnailChange) {
              captureEvent("card_thumbnail_reset");
            }
            return thumbnailChange;
          })
        );
    })
  );
}

const EMPTY_CONTENT_TOAST_ID = "card-empty-content";

/** Says that an emptied note or quote keeps its last text. */
export class TellEmptied extends Command.Service<TellEmptied>()(
  "card/TellEmptied",
  { args: { message: Schema.String } }
) {
  static readonly layer = this.toLayer(({ message }) =>
    Effect.sync(() => {
      toast(message, { id: EMPTY_CONTENT_TOAST_ID });
    })
  );
}

export const openCardCommands = Layer.mergeAll(
  CopyCard.layer,
  CopyText.layer,
  Download.layer,
  OpenCardLink.layer,
  RefreshCard.layer,
  ReplaceImage.layer,
  ResetImage.layer,
  RunAction.layer,
  SavePdf.layer,
  SendEdits.layer,
  ShowError.layer,
  TellBacklinkOpened.layer,
  TellEmptied.layer,
  TellOpened.layer
);

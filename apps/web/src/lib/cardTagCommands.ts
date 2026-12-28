import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { updateCardField } from "@/lib/cardMutations";
import { detached, StoreService, writer } from "./appStore/ui";
import { tagsWithout } from "./cardTags";
import { currentTranslations } from "./i18n";
import { cardQueries } from "./queries/cards";
import { fire } from "./scoped";
import { serverErrorMessage } from "./serverErrors";

const failure = Effect.map(
  currentTranslations,
  (words) => (key: "failed.removeTag" | "failed.tags") => (error: unknown) => {
    const { t } = words();
    captureClientException(error, { operation: "card.tags" });
    toast.error(
      serverErrorMessage(t("errors"), error, t("hooks.cardActions")(key))
    );
  }
);

/**
 * Saves a card's whole tag list. `hiddenBy` is the added tag that hides the
 * card, whose notification offers to take it off again.
 */
export class SetCardTags extends Command.Service<SetCardTags>()(
  "cards/SetTags",
  {
    args: {
      cardId: Schema.String,
      hiddenBy: Schema.NullOr(Schema.String),
      tags: Schema.Array(Schema.String),
    },
    success: Schema.TaggedStruct("SentTags", {
      saved: Schema.Boolean,
      tags: Schema.Array(Schema.String),
    }),
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const words = yield* currentTranslations;
      const failed = yield* failure;
      const send = yield* writer(updateCardField);
      const write = (cardId: string, tags: readonly string[]) =>
        send({ cardId, field: "tags", value: [...tags] }).pipe(
          Effect.match({
            onFailure: (error) => {
              failed("failed.tags")(error);
              return false;
            },
            onSuccess: () => true,
          })
        );
      return ({ cardId, hiddenBy, tags }) => {
        // Later edits to the card stay: only the added tag goes.
        const undo = Effect.suspend(() => {
          const { queryKey } = cardQueries.card({ id: cardId });
          const card = store.getQueryData<{ tags?: string[] } | null>(queryKey);
          return write(
            cardId,
            tagsWithout(card?.tags ?? tags, hiddenBy ? [hiddenBy] : [])
          );
        });
        return write(cardId, tags).pipe(
          Effect.map((saved) => {
            if (saved && hiddenBy) {
              const { t } = words();
              toast(t("hooks.cardActions")("hiddenByTag", { tag: hiddenBy }), {
                action: {
                  label: t("common")("undo"),
                  onClick: () => fire(undo),
                },
                duration: UNDO_TOAST_DURATION_MS,
              });
            }
            return { _tag: "SentTags" as const, saved, tags };
          }),
          detached
        );
      };
    })
  );
}

/** Takes one of Teak's own tags off a card. */
export class RemoveAiTag extends Command.Service<RemoveAiTag>()(
  "cards/RemoveAiTag",
  { args: { cardId: Schema.String, tag: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const failed = yield* failure;
      const send = yield* writer(updateCardField);
      return ({ cardId, tag }) =>
        send({ cardId, field: "removeAiTag", tagToRemove: tag }).pipe(
          Effect.match({
            onFailure: failed("failed.removeTag"),
            onSuccess: () => undefined,
          }),
          detached
        );
    })
  );
}

/** Says that the card already has the tag. */
export class TellAlreadyTagged extends Command.Service<TellAlreadyTagged>()(
  "cards/TellAlreadyTagged",
  { args: { tag: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) =>
        ({ tag }) =>
          Effect.sync(() => {
            toast(words().t("hooks.cardActions")("alreadyTagged", { tag }));
          })
    )
  );
}

export const cardTagCommands = Layer.mergeAll(
  SetCardTags.layer,
  RemoveAiTag.layer,
  TellAlreadyTagged.layer
);

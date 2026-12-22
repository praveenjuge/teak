import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { EffectView } from "@/components/ui/EffectView";
import { setCardFolders } from "@/hooks/useCardMutations";
import { writer } from "@/lib/appStore/ui";
import { currentTranslations, I18n } from "@/lib/i18n";
import { serverErrorMessage } from "@/lib/serverErrors";
import { FolderChooser } from "./FolderChooser";

const FolderIds = Schema.Array(Schema.String);
const Message = UiSchema.TaggedEnum({
  Chose: { id: Schema.String },
  Closed: {},
  Failed: { message: Schema.String, previous: FolderIds },
  Saved: {},
});
const Event = UiSchema.TaggedEnum({ Close: {} });

class SaveCardFolders extends Command.Service<SaveCardFolders>()(
  "folders/SaveCardFolders",
  {
    args: { cardId: Schema.String, folderIds: FolderIds, previous: FolderIds },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const save = yield* writer(setCardFolders);
      return ({ cardId, folderIds, previous }) =>
        save({ body: { folderIds: [...folderIds] }, params: { cardId } }).pipe(
          Effect.match({
            onFailure: (error) =>
              Message.Failed({
                message: serverErrorMessage(
                  words().t("errors"),
                  error,
                  words().t("folders.cardFolders")("changeFailed")
                ),
                previous,
              }),
            onSuccess: () => Message.Saved(),
          })
        );
    })
  );
}

/** Checks the folders a card is in, saving each change as it's made. */
const CardFolders = Html.component({
  name: "CardFolders",
  model: Schema.Struct({
    checked: FolderIds,
    error: Schema.NullOr(Schema.String),
  }),
  props: Schema.Struct({ cardId: Schema.String, folderIds: FolderIds }),
  message: Message,
  events: Event,
  reads: { i18n: I18n },
})
  .make({
    init: ($) => ({ checked: $.props.folderIds, error: null }),
    update: {
      Chose: ($, { id }) => {
        const previous = $.model.checked;
        const folderIds = previous.includes(id)
          ? previous.filter((other) => other !== id)
          : [...previous, id];
        return $.evolve({ checked: folderIds, error: null }).run(
          SaveCardFolders.make({
            cardId: $.props.cardId,
            folderIds,
            previous,
          })
        );
      },
      Closed: ($) => $.emit(Event.Close()),
      Failed: ($, { message, previous }) =>
        $.evolve({ checked: previous, error: message }),
      Saved: ($) => $.model,
    },
    view: (h, { checked, error }) => {
      const t = h.reads.i18n.t("folders.cardFolders");
      return FolderChooser(h, {
        props: {
          checked,
          description:
            checked.length === 0
              ? t("notInFolder")
              : t("inFolders", { count: checked.length }),
          error,
          except: null,
          title: t("title"),
        },
        onEmit: {
          Chose: ({ id }) => Message.Chose({ id }),
          Close: () => Message.Closed(),
        },
      });
    },
  })
  .pipe(Component.provide(SaveCardFolders.layer));

export function CardFoldersDialog({
  cardId,
  folderIds,
  open,
  onOpenChange,
}: {
  cardId: string | null;
  folderIds: readonly string[];
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  return open && cardId ? (
    <EffectView
      component={CardFolders}
      key={cardId}
      onEmit={() => onOpenChange(false)}
      props={{ cardId, folderIds }}
    />
  ) : null;
}

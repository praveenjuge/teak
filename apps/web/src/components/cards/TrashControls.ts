import { TRASH_RETENTION_MS } from "@teak/shared/constants";
import { Effect, Queue, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiSchema from "effect/ui/UiSchema";
import { Info, Trash } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { shareQuery, writer } from "@/lib/appStore/ui";
import { isRateLimitError } from "@/lib/cardErrors";
import { currentTranslations, I18n } from "@/lib/i18n";
import { handleLibraryCommand } from "@/lib/libraryCommands";
import { cardQueries } from "@/lib/queries/cards";
import { LazyConfirmation } from "./cardDialogs";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = Math.round(TRASH_RETENTION_MS / DAY_MS);

const TrashCount = shareQuery("TrashCount", cardQueries.trashCount({}));

const Message = UiSchema.TaggedEnum({
  Asked: {},
  Cancelled: {},
  Confirmed: {},
});

class EmptyTrash extends Command.Service<EmptyTrash>()("cards/EmptyTrash", {
  args: {},
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const send = yield* writer(v1Mutation("emptyTrash"));
      return () =>
        send({}).pipe(
          Effect.match({
            onFailure: (error) => {
              const t = words().t("cards.emptyTrash");
              toast.error(
                isRateLimitError(error) ? t("rateLimited") : t("failed")
              );
            },
            onSuccess: ({ count, more }) => {
              const t = words().t("cards.emptyTrash");
              toast.success(more ? t("emptyingAll") : t("emptying", { count }));
            },
          })
        );
    })
  );
}

/** Says there is nothing to delete, to the command palette's Empty Trash. */
class SayEmpty extends Command.Service<SayEmpty>()("cards/SayTrashEmpty", {
  args: {},
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) => () =>
        Effect.sync(() => {
          toast(words().t("screens.cards")("emptyTrash"));
        })
    )
  );
}

/** Deletes everything in Trash, once asked and answered. */
const EmptyTrashButton = Html.component({
  name: "EmptyTrashButton",
  model: Schema.Struct({ asking: Schema.Boolean, used: Schema.Boolean }),
  message: Message,
  reads: { i18n: I18n, trash: TrashCount },
})
  .make({
    init: () => ({ asking: false, used: false }),
    update: {
      Asked: ($) =>
        (dataOf($.reads.trash)?.count ?? 0) > 0
          ? $.set({ asking: true, used: true })
          : $.run(SayEmpty.make()),
      Cancelled: ($) => $.evolve({ asking: false }),
      Confirmed: ($) => $.evolve({ asking: false }).run(EmptyTrash.make()),
    },
    subscriptions: () => [
      Subscription.make("emptyTrash", null, () =>
        Stream.unwrap(
          Effect.map(AtomRegistry.AtomRegistry, (registry) =>
            Stream.callback<typeof Message.Type>((queue) =>
              handleLibraryCommand("emptyTrash", () => {
                Queue.offerUnsafe(queue, Message.Asked());
                return true;
              }).pipe(
                Effect.provideService(AtomRegistry.AtomRegistry, registry)
              )
            )
          )
        )
      ),
    ],
    view: (h, { asking, used }) => {
      const t = h.reads.i18n.t("cards.emptyTrash");
      const trash = dataOf(h.reads.trash);
      const count = trash?.count ?? 0;
      return h.div.class("no-box").children(
        h.button
          .attrs({ "data-slot": "button", type: "button" })
          .class(
            buttonVariants({ size: "sm", variant: "outline" }),
            "no-shrink"
          )
          .disabled(count === 0)
          .on("click", Message.Asked())
          .children(Icon(h, Trash), t("button")),
        used &&
          LazyConfirmation(h, {
            props: {
              cancelLabel: h.reads.i18n.t("common")("cancel"),
              confirmLabel: t("confirm"),
              description: trash?.more
                ? t("descriptionAtLeast", { count })
                : t("description", { count }),
              open: asking && count > 0,
              title: t("title"),
            },
            onEmit: {
              Cancel: () => Message.Cancelled(),
              Closed: () => Message.Cancelled(),
              Confirm: () => Message.Confirmed(),
            },
          })
      );
    },
  })
  .pipe(Component.provide(EmptyTrash.layer), Component.provide(SayEmpty.layer));

/** Says how long Trash keeps a card, beside the button that empties it now. */
export const TrashAlert = Html.component({
  name: "TrashAlert",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.div
      .class("trash-alert")
      .children(
        Icon(h, Info),
        h.p
          .class("trash-alert-text")
          .children(
            h.reads.i18n.t("cards.trash")("retention", { days: RETENTION_DAYS })
          ),
        EmptyTrashButton(h, { key: "empty", props: {} })
      ),
});

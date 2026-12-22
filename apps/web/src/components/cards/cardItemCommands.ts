import { Effect, Fiber, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { copyCard } from "@/hooks/useCardClipboard";
import { v1Mutation } from "@/lib/appQueries";
import { detached, StoreService, writer } from "@/lib/appStore/ui";
import { currentTranslations } from "@/lib/i18n";
import { openCardLink } from "@/lib/openCardLink";
import { getReprocessErrorMessage } from "@/lib/reprocessError";
import { TileCard } from "./CardTile";

const card = { card: TileCard };

export class CopyCard extends Command.Service<CopyCard>()("cards/Copy", {
  args: card,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const t = yield* currentTranslations;
      return (args) =>
        copyCard(store, args.card, { t: t().t("hooks.clipboard") }).pipe(
          // At once: a browser only lets a page copy just after a press.
          Effect.forkDetach({ startImmediately: true }),
          Effect.flatMap(Fiber.join)
        );
    })
  );
}

export class OpenCardLink extends Command.Service<OpenCardLink>()(
  "cards/OpenLink",
  { args: card }
) {
  static readonly layer = this.toLayer((args) =>
    Effect.sync(() => {
      openCardLink(args.card);
    })
  );
}

/** Reads the card's page or file again, and says in a toast how it went. */
export class RefreshCard extends Command.Service<RefreshCard>()(
  "cards/Refresh",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const send = yield* writer(v1Mutation("refreshCard"));
      const t = yield* currentTranslations;
      return ({ cardId }) =>
        send({ params: { cardId } }).pipe(
          Effect.match({
            onSuccess: () => {
              toast.success(t().t("hooks.reprocess")("started"));
            },
            onFailure: (error) => {
              toast.error(
                getReprocessErrorMessage(
                  error,
                  t().t("lib.reprocess"),
                  t().t("errors")
                )
              );
            },
          }),
          detached
        );
    })
  );
}

import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect, Layer, Schema } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { detached, StoreService } from "@/lib/appStore/ui";
import { writeCardField } from "@/lib/cardMutations";
import { currentTranslations } from "@/lib/i18n";
import { markdownTools } from "@/lib/markdownLater";
import { forgetUpload } from "@/lib/upload/pendingUploads";
import { retryUpload } from "@/lib/upload/uploads";
import { TileCard } from "./CardTile";
import { CopyCard, OpenCardLink, RefreshCard } from "./cardItemCommands";
import { warmCard } from "./warmCard";

const card = { card: TileCard };

/** `warmCard`, for a card's tile. */
export class WarmCard extends Command.Service<WarmCard>()("cards/Warm", {
  args: { ...card, detail: Schema.Boolean },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      StoreService,
      (store) =>
        ({ card: warmed, detail }) =>
          warmCard(store, warmed, detail)
    )
  );
}

/** Ticks or unticks one task of a note, in place. */
export class TickTask extends Command.Service<TickTask>()("cards/TickTask", {
  args: {
    cardId: Schema.String,
    task: Schema.Struct({
      checked: Schema.Boolean,
      line: Schema.Number,
      text: Schema.String,
    }),
  },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const write = writeCardField(yield* StoreService);
      const words = yield* currentTranslations;
      return ({ cardId, task }) =>
        // The tools move the task on screen before the server answers.
        Effect.andThen(
          markdownTools,
          write({ cardId, field: "task", task })
        ).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              captureClientException(error, { operation: "card.tick_task" });
              toast.error(words().t("hooks.cardActions")("doneUpdateFailed"));
            })
          ),
          Effect.asVoid,
          detached
        );
    })
  );
}

export class RetryUpload extends Command.Service<RetryUpload>()(
  "cards/RetryUpload",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) =>
        ({ cardId }) =>
          Effect.provideContext(retryUpload(cardId), context)
    )
  );
}

export class RemoveUpload extends Command.Service<RemoveUpload>()(
  "cards/RemoveUpload",
  { args: { cardId: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) =>
        ({ cardId }) =>
          Effect.provideContext(forgetUpload(cardId), context)
    )
  );
}

export const cardCommands = Layer.mergeAll(
  CopyCard.layer,
  OpenCardLink.layer,
  RefreshCard.layer,
  TickTask.layer,
  WarmCard.layer,
  RetryUpload.layer,
  RemoveUpload.layer
);

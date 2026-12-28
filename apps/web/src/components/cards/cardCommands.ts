import { Effect, Layer, Schema } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import { StoreService } from "@/lib/appStore/ui";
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
  WarmCard.layer,
  RetryUpload.layer,
  RemoveUpload.layer
);

import type { BulkCardAction } from "@teak/shared/cards/bulkCardActions";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as UiSchema from "effect/ui/UiSchema";
import { toast } from "@/components/ui/toast";
import { detached } from "@/lib/appStore/ui";
import {
  type CardGridSource,
  CardRunners,
  type RunnableCardActionId,
} from "@/lib/cardRunner";
import type { ClientCard } from "@/lib/cardTypes";
import { copyText } from "@/lib/clipboard";
import { currentTranslations } from "@/lib/i18n";
import { TileCard } from "../cards/CardTile";

const COPY_LINKS_TOAST_ID = "copy-links";
const CardIds = Schema.Array(Schema.String);

const named = <T extends string>() =>
  Schema.declare((value: unknown): value is T => typeof value === "string");

export const BulkTarget = Schema.Struct({
  folderId: Schema.String,
  folderName: Schema.String,
  fromFolderId: Schema.optional(Schema.String),
  fromFolderName: Schema.optional(Schema.String),
});

/** How a command that changed the picked cards went. */
export const GridAnswer = UiSchema.TaggedEnum({
  Ran: { failedIds: CardIds },
  DeletedForever: { failedIds: CardIds },
});

/**
 * These finish even if the grid goes first, as it does when its last card
 * is archived: the notification with Undo still comes.
 */
export class RunBulk extends Command.Service<RunBulk>()("grids/RunBulk", {
  args: {
    action: named<BulkCardAction>(),
    cardIds: CardIds,
    folder: Schema.optional(BulkTarget),
    /** The folders each card was in, for Undo. */
    priorFolderIds: Schema.optional(Schema.ReadonlyMap(Schema.String, CardIds)),
    tags: Schema.optional(CardIds),
  },
  success: GridAnswer,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardRunners,
      (runner) =>
        ({ action, cardIds, folder, priorFolderIds, tags }) =>
          detached(
            runner.runBulk(action, [...cardIds], {
              ...(folder ? { folder, priorFolderIds } : {}),
              ...(tags ? { tags: [...tags] } : {}),
            })
          ).pipe(Effect.map(({ failedIds }) => GridAnswer.Ran({ failedIds })))
    )
  );
}

export class RunCard extends Command.Service<RunCard>()("grids/RunCard", {
  args: {
    action: named<RunnableCardActionId>(),
    card: TileCard,
    source: named<CardGridSource>(),
  },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardRunners,
      (runner) =>
        ({ action, card, source }) =>
          Effect.asVoid(
            detached(runner.run(action, card as unknown as ClientCard, source))
          )
    )
  );
}

/** Takes one card out of the folder the page shows. */
export class TakeOutOfFolder extends Command.Service<TakeOutOfFolder>()(
  "grids/TakeOutOfFolder",
  { args: { cardId: Schema.String, folder: BulkTarget } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardRunners,
      (runner) =>
        ({ cardId, folder }) =>
          Effect.asVoid(
            detached(
              runner.runBulk("removeFromFolder", [cardId], {
                folder,
                priorFolderIds: new Map([[cardId, [folder.folderId]]]),
              })
            )
          )
    )
  );
}

export class DeleteForever extends Command.Service<DeleteForever>()(
  "grids/DeleteForever",
  { args: { cardIds: CardIds }, success: GridAnswer }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      CardRunners,
      (runner) =>
        ({ cardIds }) =>
          detached(runner.deleteForever([...cardIds])).pipe(
            Effect.map(({ failedIds }) =>
              GridAnswer.DeletedForever({ failedIds })
            )
          )
    )
  );
}

export class CopyLinks extends Command.Service<CopyLinks>()("grids/CopyLinks", {
  args: { links: Schema.Array(Schema.String) },
}) {
  static readonly layer = this.toLayer(
    Effect.map(currentTranslations, (words) => ({ links }) => {
      const t = words().t("grids.masonry");
      return links.length === 0
        ? Effect.sync(() => {
            toast(t("noLinks"), { id: COPY_LINKS_TOAST_ID });
          })
        : Effect.asVoid(
            copyText(
              links.join("\n"),
              {
                copied: t("copiedLinks", { count: links.length }),
                failed: t("copyLinksFailed"),
              },
              COPY_LINKS_TOAST_ID
            )
          );
    })
  );
}

export const gridCommands = Layer.mergeAll(
  RunBulk.layer,
  RunCard.layer,
  TakeOutOfFolder.layer,
  DeleteForever.layer,
  CopyLinks.layer
).pipe(Layer.provide(CardRunners.layer));

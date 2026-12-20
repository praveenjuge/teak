import { Effect } from "effect";
import { appCall } from "./appApi";
import type { ClientCard } from "./cardTypes";
import { ReadKey } from "./readKeys";

/** What a new card changes beside the lists: the count, tags, top sites. */
export const NEW_CARD_READS = [
  ReadKey.cardCount,
  ReadKey.tags,
  ReadKey.topSites,
] as const;

/**
 * A card just made, in the shape the grid lists hold, so it can take its
 * placeholder's place without the lists reading again. `undefined` when it
 * can't be read quickly; the lists read again then.
 */
export const readNewCard = (
  cardId: string
): Effect.Effect<ClientCard | undefined> =>
  appCall("listCards", {
    query: { id: [cardId], include: "content,metadata,processing" },
  }).pipe(
    Effect.map(
      (answer) =>
        ((answer?.items ?? []) as unknown as ClientCard[]).find(
          (card) => card.id === cardId
        ) ?? undefined
    ),
    Effect.timeout("3 seconds"),
    // A read that fails in any way only costs the lists a read again.
    Effect.catchCause(() => Effect.succeed(undefined))
  );

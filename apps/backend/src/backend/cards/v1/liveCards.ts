import { Effect } from "effect";
import type { ReadContext } from "../../reads/context";
import type { ReadLiveCards } from "../../vault/live";
import { cards } from "../../vault/schema";
import { vaultDocument } from "../../vault/vaultSql";
import type { CardDoc } from "../finish";
import { cardAnswer } from "./reads";

/**
 * The most characters of cards one live message holds. It stays under a
 * megabyte in any script, which is all iOS takes in one message.
 */
export const MAX_LIVE_CARDS_LENGTH = 256 * 1024;

/**
 * The changed cards a live message brings along (`vault/live.ts`), each as
 * `getCard` answers it. One that doesn't fit is left for the app to read, and
 * when a read fails they all are.
 */
export const liveCards =
  (ctx: Pick<ReadContext, "env" | "vault">): ReadLiveCards =>
  (cardIds, url) =>
    Effect.gen(function* () {
      const found: unknown[] = [];
      const deletedIds: string[] = [];
      let room = MAX_LIVE_CARDS_LENGTH;
      for (const cardId of cardIds) {
        const card = yield* vaultDocument<CardDoc>(
          ctx.vault,
          cards,
          ctx.vault.sql`WHERE id = ${cardId} LIMIT 1`
        );
        if (!card) {
          deletedIds.push(cardId);
          continue;
        }
        const answer = yield* cardAnswer(ctx, card, url);
        const { length } = JSON.stringify(answer);
        if (length <= room) {
          room -= length;
          found.push(answer);
        }
      }
      return { cards: found, deletedIds };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.as(
          Effect.logWarning("[live] cards left out of a change", cause),
          {}
        )
      )
    );

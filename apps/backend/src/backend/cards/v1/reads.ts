import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Clock, Effect } from "effect";
import type { ReadContext } from "../../reads/context";
import {
  type V1Call,
  V1Error,
  type V1Reads,
  v1Json,
} from "../../reads/v1/envelope";
import { vaultRows } from "../../vault/vaultSql";
import { type CardDoc, finishedCardDetail } from "../finish";
import { readOwnCard } from "../reads";
import { cardContent } from "./cardContent";
import { invalidInput } from "./cardParams";
import { loadCardLinks, serializeCard } from "./cardSerialize";
import { listCardChanges } from "./cardChanges";
import { listCards } from "./listCards";

const notFound = () => new V1Error(404, "NOT_FOUND", "Card not found");

const loadCard = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: { params: { cardId: string } },
  { includeTrashed = false } = {}
): Effect.fn.Return<CardDoc, V1Error> {
  const card = yield* readOwnCard(ctx, call.params.cardId);
  if (!card || (card.isDeleted && !includeTrashed)) {
    return yield* Effect.fail(notFound());
  }
  return card;
});

const findDuplicateCard = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call<"findDuplicateCard">
) {
  const url = call.query.url.trim();
  if (!url || url.length > 8192 || !isSafeExternalUrl(url)) {
    return yield* Effect.fail(invalidInput("Provide an HTTP or HTTPS URL"));
  }
  const key = urlKey(url);
  const [row] = key
    ? yield* vaultRows<{ id: string }>(
        ctx.vault.sql<{
          id: string;
        }>`SELECT id FROM cards WHERE url_key = ${key} AND is_deleted IS NULL ORDER BY creation_time DESC, id DESC LIMIT 1`
      )
    : [];
  return v1Json(200, { cardId: row?.id ?? null });
});

/** One card as `getCard` answers it. */
export const cardAnswer = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "env" | "vault">,
  card: CardDoc,
  url: string
) {
  return serializeCard(
    ctx.env,
    yield* finishedCardDetail(ctx, card),
    url,
    yield* Clock.currentTimeMillis,
    yield* loadCardLinks(ctx, card)
  );
});

const getCard = Effect.fn("v1.getCard")(function* (
  ctx: ReadContext,
  call: V1Call<"getCard">
) {
  const card = yield* loadCard(ctx, call, {
    includeTrashed: call.query.includeTrashed,
  });
  return v1Json(200, yield* cardAnswer(ctx, card, call.url));
});

const getCardContent = Effect.fn("v1.getCardContent")(function* (
  ctx: ReadContext,
  call: V1Call<"getCardContent">
) {
  const card = yield* loadCard(ctx, call);
  return v1Json(200, yield* cardContent(ctx, card, call.query.kind));
});

export const CARD_V1_READS: V1Reads = {
  listCards,
  listCardChanges,
  findDuplicateCard,
  getCard,
  getCardContent,
};

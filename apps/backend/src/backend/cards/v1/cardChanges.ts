import { PUBLIC_API_DEFAULT_LIMIT } from "@teak/shared/service/publicApiLimits";
import { Clock, Effect } from "effect";
import type { Doc } from "../../documents/model";
import type { ReadContext } from "../../reads/context";
import { decodePageCursor, encodePageCursor } from "../../reads/pagination";
import { type V1Call, v1Json } from "../../reads/v1/envelope";
import { cards, cardTombstones } from "../../vault/schema";
import {
  and,
  asc,
  eq,
  gt,
  gte,
  or,
  orderBy,
  sql,
  whereClause,
} from "../../vault/sqlExpr";
import { vaultDocuments } from "../../vault/vaultSql";
import { type CardDoc, finishedCards } from "../finish";
import {
  decodeChangesCursor,
  encodeChangesCursor,
  type TombstoneCursor,
} from "./cardCursors";
import { parseOptionalString } from "./cardParams";
import { serializeCard, withTranscripts } from "./cardSerialize";

// `GET /v1/cards/changes`: the cards that changed since a time, then the ones
// deleted for good.

type ChangesPosition = [number, number, string];

const isChangesPosition = (value: unknown): value is ChangesPosition =>
  Array.isArray(value) &&
  value.length === 3 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number" &&
  typeof value[2] === "string";

export const listCardChanges = Effect.fn("v1.listCardChanges")(function* (
  ctx: ReadContext,
  call: V1Call<"listCardChanges">
) {
  const { cursor, limit = PUBLIC_API_DEFAULT_LIMIT, since } = call.query;
  const decoded = yield* decodeChangesCursor(parseOptionalString(cursor));
  const active: CardDoc[] = [];
  const deletedIds: string[] = [];
  let tombstoneAfter: TombstoneCursor | undefined;
  const respond = (pageInfo: { hasMore: boolean; nextCursor: string | null }) =>
    finishedCards(ctx, active).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* (finished) {
          const now = yield* Clock.currentTimeMillis;
          return v1Json(200, {
            deletedIds,
            items: (yield* withTranscripts(ctx, finished)).map((card) =>
              serializeCard(ctx.env, card, call.url, now)
            ),
            pageInfo,
          });
        })
      )
    );
  if (decoded.phase === "cards") {
    const position = yield* decodePageCursor(decoded.cursor, isChangesPosition);
    const rows =
      position === "end"
        ? []
        : yield* vaultDocuments<CardDoc>(
            ctx.vault,
            cards,
            sql`${whereClause(
              and(
                gte(cards.updatedAt, since),
                position ? changesAfter(position) : undefined
              )
            )} ${orderBy(
              asc(cards.updatedAt),
              asc(cards.creationTime),
              asc(cards.id)
            )} LIMIT ${limit}`
          );
    for (const card of rows) {
      if (card.isDeleted) {
        deletedIds.push(card.id);
      } else {
        active.push(card);
      }
    }
    const last = rows.at(-1);
    if (rows.length === limit && last) {
      return yield* respond({
        hasMore: true,
        nextCursor: encodeChangesCursor({
          phase: "cards",
          cursor: encodePageCursor([
            last.updatedAt,
            last.creationTime,
            last.id,
          ]),
        }),
      });
    }
  } else {
    tombstoneAfter = decoded.after;
  }
  const remaining = limit - active.length - deletedIds.length;
  if (remaining <= 0) {
    return yield* respond({
      hasMore: true,
      nextCursor: encodeChangesCursor({ phase: "tombstones" }),
    });
  }
  const lowerBound = Math.max(since, tombstoneAfter?.deletedAt ?? since);
  const tombstones = yield* vaultDocuments<Doc<"cardTombstones">>(
    ctx.vault,
    cardTombstones,
    ctx.vault
      .sql`WHERE deleted_at >= ${lowerBound} ${tombstoneAfter ? ctx.vault.sql`AND (deleted_at > ${tombstoneAfter.deletedAt} OR creation_time > ${tombstoneAfter.creationTime})` : ctx.vault.sql``} ORDER BY deleted_at, creation_time, id LIMIT ${remaining + 1}`
  );
  const taken = tombstones.slice(0, remaining);
  deletedIds.push(...taken.map((row) => row.cardId));
  const last = taken.at(-1);
  return yield* respond(
    tombstones.length > remaining && last
      ? {
          hasMore: true,
          nextCursor: encodeChangesCursor({
            phase: "tombstones",
            after: {
              creationTime: last.creationTime,
              deletedAt: last.deletedAt,
            },
          }),
        }
      : { hasMore: false, nextCursor: null }
  );
});

const changesAfter = ([updatedAt, creationTime, id]: ChangesPosition) =>
  or(
    gt(cards.updatedAt, updatedAt),
    and(eq(cards.updatedAt, updatedAt), gt(cards.creationTime, creationTime)),
    and(
      eq(cards.updatedAt, updatedAt),
      eq(cards.creationTime, creationTime),
      gt(cards.id, id)
    )
  );

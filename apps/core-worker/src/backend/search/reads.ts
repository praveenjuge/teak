import { documentSize, type Value } from "@teak/api/appApi/value";
import { TRASH_COUNT_LIMIT } from "@teak/shared/constants";
import { cardUrlHost, hostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect, Schema } from "effect";
import { downloadUrl } from "../cards/fileUrls";
import type { CardDoc } from "../cards/finish";
import { keepVisible } from "../cards/list";
import { appRead, DocumentId, ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { cards } from "../vault/schema";
import { eq } from "../vault/sqlExpr";
import { loadCard } from "./common";
import { cardListRange, takeRange } from "./lists";
import { type KeyedRange, pageKeyed, type RowPage } from "./paging";

const TOP_SITES_SCAN_LIMIT = 500;
const TOP_SITES_TEXT_SCAN_LIMIT = 200;
const TOP_SITES_DEFAULT_LIMIT = 8;
const TOP_SITES_MAX_LIMIT = 20;

export const listTopSites = appRead(
  Schema.Struct({ limit: Schema.optional(Schema.Finite) }),
  Effect.fnUntraced(function* (ctx, args) {
    if (!ctx.teakUserId) {
      return [];
    }
    const limit = Math.min(
      TOP_SITES_MAX_LIMIT,
      Math.max(1, Math.floor(args.limit ?? TOP_SITES_DEFAULT_LIMIT))
    );
    const ofType = (type: "link" | "text", count: number) =>
      takeRange(ctx, cardListRange({ types: [type] }, "desc"), count);
    const counts = new Map<string, number>();
    for (const card of keepVisible([
      ...(yield* ofType("link", TOP_SITES_SCAN_LIMIT)),
      ...(yield* ofType("text", TOP_SITES_TEXT_SCAN_LIMIT)),
    ])) {
      const host = cardUrlHost(card);
      if (host) {
        counts.set(host, (counts.get(host) ?? 0) + 1);
      }
    }
    return Array.from(counts, ([host, count]) => ({
      host,
      label: hostForDisplay(host),
      count,
    }))
      .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
      .slice(0, limit);
  })
);

const TRASH_COUNT_BYTES = 8 * 1024 * 1024;
const TRASH_COUNT_BATCH = 50;

const TRASHED_CARDS: KeyedRange<CardDoc> = {
  table: cards,
  where: eq(cards.isDeleted, true),
  columns: [cards.savedAt, cards.creationTime, cards.id],
  keyOf: (card) => [card.savedAt, card._creationTime, card._id],
  order: "asc",
};

/**
 * `countTrashedCards`: one page of trashed cards, oldest saved
 * first. It stops at `TRASH_COUNT_LIMIT` cards or once it has read 8 MiB of
 * them, and a page that stops says there may be more without looking.
 */
export const countTrashedCards = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">
) {
  let count = 0;
  let bytes = 0;
  let cursor: string | null = null;
  while (true) {
    const batch: RowPage<CardDoc> = yield* pageKeyed(ctx, TRASHED_CARDS, {
      cursor,
      numItems: TRASH_COUNT_BATCH,
    });
    for (const card of batch.rows) {
      count += 1;
      bytes += documentSize(card as unknown as Record<string, Value>);
      if (count >= TRASH_COUNT_LIMIT || bytes >= TRASH_COUNT_BYTES) {
        return { count, more: true };
      }
    }
    if (batch.isDone) {
      return { count, more: false };
    }
    cursor = batch.continueCursor;
  }
});

export const trashCount = appRead(
  Schema.Struct({}),
  Effect.fnUntraced(function* (ctx) {
    return ctx.teakUserId
      ? yield* countTrashedCards(ctx)
      : { count: 0, more: false };
  })
);

const UNAUTHENTICATED_ERROR = {
  code: "UNAUTHENTICATED",
  message: "User must be authenticated",
};

export const getFileDownloadUrl = appRead(
  Schema.Struct({ cardId: DocumentId }),
  Effect.fn("search.getFileDownloadUrl")(function* (ctx: ReadContext, args) {
    if (!ctx.teakUserId) {
      return yield* Effect.fail(new ReadError(UNAUTHENTICATED_ERROR));
    }
    const card = yield* loadCard(ctx, args.cardId);
    if (!card) {
      // A plain error, answered as a 500.
      return yield* Effect.fail(new Error("Card not found"));
    }
    const fileName = card.fileMetadata?.fileName;
    if (!(card.fileKey && fileName)) {
      return null;
    }
    return yield* downloadUrl(ctx.env, card.fileKey, fileName);
  })
);

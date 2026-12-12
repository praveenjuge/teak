import type { Doc } from "@teak/api/appApi/model";
import type { BulkCardOperation } from "@teak/api/contract";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { bulkItemProblem } from "@teak/shared/bulkItems";
import {
  explainInvalidCardSource,
  normalizeCardSource,
} from "@teak/shared/cardSource";
import {
  CARD_ERROR_CODES,
  type CardType,
  cardTypes,
} from "@teak/shared/constants";
import { isSafeExternalUrl, UnsafeUrlError } from "@teak/shared/utils/safeUrl";
import { Result } from "effect";
import { type ApiCardSource, changeSourceFor } from "../../auth/v1Caller";
import { isDocumentId, ReadError } from "../../reads/appApi";
import { cards } from "../../vault/schema";
import { refuse, type WriteContext } from "../../writes/context";
import { queueBackendEvent, queueCardProcessing } from "../../writes/outbox";
import { applyCardAction, normalizeBulkTags } from "../bulk";
import { createCardForUser } from "../createCard";
import {
  onlyAddsToTarget,
  requireFolderForUser,
  smartFolderMembership,
} from "../folderMembership";
import { type CardFieldEdit, updateCardFields } from "../updateCard";
import {
  explainCardTypeMismatch,
  explainInvalidTags,
  explainOversizedText,
  parseStringArray,
} from "./payloads";

// POST /v1/cards/bulk (`executeBulkCardsForUser` in `publicApi/cards.ts`):
// one operation over up to 50 items. Each item runs in a savepoint of its
// own, so one that fails leaves nothing behind and the rest still land.

type CardDoc = Doc<"cards">;

const isCardId = (value: string) => isDocumentId(value);

const bulkItemTags = (payload: Record<string, unknown>) =>
  Array.isArray(payload.tags)
    ? parseStringArray(
        payload.tags.filter(
          (value): value is string => typeof value === "string"
        )
      )
    : undefined;

const bulkCardSource = (payload: Record<string, unknown>) => ({
  sourceTitle: payload.sourceTitle as string | undefined,
  sourceUrl: payload.sourceUrl as string | undefined,
});

const assertBulkCreatePayload = (payload: Record<string, unknown>) => {
  const content =
    typeof payload.content === "string" ? payload.content : undefined;
  const url = typeof payload.url === "string" ? payload.url.trim() : undefined;
  const type =
    typeof payload.cardType === "string" ? payload.cardType : undefined;
  if (type && !cardTypes.includes(type as CardType)) {
    throw refuse(
      "INVALID_INPUT",
      "Each create item `cardType` must be a valid card type"
    );
  }
  if (url && !isSafeExternalUrl(url)) {
    throw refuse(
      "INVALID_INPUT",
      "Each create item `url` must use the http or https scheme"
    );
  }
  for (const key of ["pageSnapshotKey", "sourceUrl", "sourceTitle"] as const) {
    if (payload[key] !== undefined && typeof payload[key] !== "string") {
      throw refuse(
        "INVALID_INPUT",
        `Each create item \`${key}\` must be a string`
      );
    }
  }
  const oversized = explainOversizedText(payload);
  if (oversized) {
    throw refuse("CONTENT_TOO_LARGE", oversized);
  }
  const tags = bulkItemTags(payload);
  const createError =
    explainInvalidTags(tags) ??
    explainInvalidCardSource(bulkCardSource(payload)) ??
    explainCardTypeMismatch({
      cardType: type,
      content,
      notes: typeof payload.notes === "string" ? payload.notes : undefined,
      tags,
    });
  if (createError) {
    throw refuse("INVALID_INPUT", createError);
  }
};

const requireActiveBulkCard = (ctx: WriteContext, cardId: string): CardDoc => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.isDeleted === true) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  return card;
};

const assertBulkUpdatePayload = (
  payload: Record<string, unknown>,
  card: CardDoc
) => {
  if (
    payload.url !== undefined &&
    !(typeof payload.url === "string" && isSafeExternalUrl(payload.url.trim()))
  ) {
    throw refuse(
      "INVALID_INPUT",
      "Each update item `url` must be an http or https URL"
    );
  }
  if (
    typeof payload.content === "string" &&
    card.type !== "text" &&
    !payload.content.trim()
  ) {
    throw refuse(
      "INVALID_INPUT",
      "Text content cannot be empty for this card type"
    );
  }
  const oversized = explainOversizedText(payload);
  if (oversized) {
    throw refuse("CONTENT_TOO_LARGE", oversized);
  }
};

/**
 * The folders of an `addToFolder`, `removeFromFolder` or `moveToFolder`
 * item, resolved as `applyBulkCardAction` does: a smart folder can't be the
 * target, and moving out of one only adds the card to the target.
 */
const bulkItemFolders = (
  ctx: WriteContext,
  operation: BulkCardOperation,
  payload: Record<string, unknown>
) => {
  if (
    operation !== "addToFolder" &&
    operation !== "removeFromFolder" &&
    operation !== "moveToFolder"
  ) {
    return null;
  }
  const folder = requireFolderForUser(ctx, String(payload.folderId));
  if (folder.kind === "smart") {
    throw smartFolderMembership();
  }
  const fromFolder =
    operation === "moveToFolder" && typeof payload.fromFolderId === "string"
      ? requireFolderForUser(ctx, payload.fromFolderId)
      : undefined;
  const addOnly = operation === "moveToFolder" && onlyAddsToTarget(fromFolder);
  return { addOnly, folder, fromFolder: addOnly ? undefined : fromFolder };
};

interface BulkArgs {
  /** The page snapshots the caller may attach (`acceptPendingPageSnapshot`). */
  acceptedSnapshots: ReadonlySet<string>;
  cardSource: ApiCardSource;
  items: unknown[];
  operation: BulkCardOperation;
}

const runItem = (
  ctx: WriteContext,
  { acceptedSnapshots, cardSource, operation }: BulkArgs,
  item: unknown,
  index: number
): Record<string, unknown> => {
  const problem = bulkItemProblem(operation, item);
  if (problem) {
    throw refuse("INVALID_INPUT", problem);
  }
  const payload = item as Record<string, unknown>;
  switch (operation) {
    case "create": {
      assertBulkCreatePayload(payload);
      let requestedType: CardType | undefined;
      if (typeof payload.cardType === "string") {
        requestedType = payload.cardType as CardType;
      } else if (typeof payload.url === "string" && payload.url.trim()) {
        requestedType = "link";
      }
      const { cardId, outcome, wasArchived } = createCardForUser(
        ctx,
        {
          content: typeof payload.content === "string" ? payload.content : "",
          url: typeof payload.url === "string" ? payload.url : undefined,
          notes:
            typeof payload.notes === "string"
              ? payload.notes.trim() || undefined
              : undefined,
          ...normalizeCardSource(bulkCardSource(payload)),
          ...(typeof payload.pageSnapshotKey === "string" &&
          acceptedSnapshots.has(payload.pageSnapshotKey)
            ? { pageSnapshotKey: payload.pageSnapshotKey }
            : {}),
          tags: bulkItemTags(payload),
          type: requestedType,
        },
        { source: cardSource }
      );
      return {
        index,
        status: "success",
        cardId,
        ...(outcome === "resaved" ? { resaved: true } : {}),
        ...(wasArchived ? { wasArchived: true } : {}),
      };
    }
    case "update": {
      const cardId = String(payload.cardId ?? "");
      if (!isCardId(cardId)) {
        throw refuse(
          "INVALID_INPUT",
          "Each update item must include a valid `cardId`"
        );
      }
      const tags = bulkItemTags(payload);
      const tagError = explainInvalidTags(tags);
      if (tagError) {
        throw refuse("INVALID_INPUT", tagError);
      }
      assertBulkUpdatePayload(payload, requireActiveBulkCard(ctx, cardId));
      const edits: CardFieldEdit[] = [];
      if (typeof payload.content === "string") {
        edits.push({ field: "content", value: payload.content });
      }
      if (typeof payload.url === "string") {
        edits.push({ field: "url", value: payload.url.trim() });
      }
      if (payload.notes === null || typeof payload.notes === "string") {
        edits.push({ field: "notes", value: payload.notes });
      }
      if (tags !== undefined) {
        edits.push({ field: "tags", value: tags });
      }
      const { pipelineDelayMs } = updateCardFields(ctx, cardId, edits, {
        deferPipelineSchedule: true,
      });
      if (pipelineDelayMs !== null) {
        queueCardProcessing(ctx, cardId, {
          delayMs: pipelineDelayMs,
          reset: true,
        });
      }
      return { index, status: "success", cardId };
    }
    default: {
      const cardId = String(payload.cardId ?? "");
      if (!isCardId(cardId)) {
        throw refuse(
          "INVALID_INPUT",
          "Each bulk item must include a valid `cardId`"
        );
      }
      let action: BulkCardAction = operation;
      if (operation === "favorite") {
        action = payload.isFavorited ? "favorite" : "unfavorite";
      }
      const tags =
        action === "addTags" || action === "removeTags"
          ? normalizeBulkTags(
              Array.isArray(payload.tags)
                ? payload.tags.filter(
                    (value): value is string => typeof value === "string"
                  )
                : undefined,
              action
            )
          : undefined;
      if (action !== "delete" && action !== "restore") {
        requireActiveBulkCard(ctx, cardId);
      }
      const folders = bulkItemFolders(ctx, operation, payload);
      if (folders?.addOnly) {
        action = "addToFolder";
      }
      applyCardAction(ctx, {
        cardId,
        action,
        tags,
        folder: folders?.folder,
        fromFolder: folders?.fromFolder,
        source: changeSourceFor(cardSource),
      });
      return { index, status: "success", cardId };
    }
  }
};

/** `executeBulkCardsForUser`. */
export const executeBulkCards = (ctx: WriteContext, args: BulkArgs) => {
  const results: Record<string, unknown>[] = [];
  const failedIds: string[] = [];
  let succeeded = 0;
  let stoppedAtLimit = false;

  for (const [index, item] of args.items.entries()) {
    const attempted = Result.try(() => {
      results.push(ctx.savepoint(() => runItem(ctx, args, item, index)));
      succeeded += 1;
    });
    if (Result.isFailure(attempted)) {
      const error = attempted.failure;
      let message = "Bulk operation failed";
      let code = "INTERNAL_ERROR";
      if (error instanceof ReadError) {
        const data = error.data as { code?: unknown; message?: unknown } | null;
        if (typeof data?.message === "string") {
          message = data.message;
          code = typeof data.code === "string" ? data.code : "BAD_REQUEST";
        }
      } else if (error instanceof Error) {
        message = error.message;
        if (error instanceof UnsafeUrlError) {
          code = "INVALID_INPUT";
        }
      }
      stoppedAtLimit ||= code === CARD_ERROR_CODES.CARD_LIMIT_REACHED;
      results.push({ code, index, status: "error", error: message });
      const failedId =
        item && typeof item === "object" && !Array.isArray(item)
          ? (item as Record<string, unknown>).cardId
          : undefined;
      if (typeof failedId === "string" && failedId) {
        failedIds.push(failedId);
      }
    }
  }

  if (stoppedAtLimit) {
    queueBackendEvent(ctx, "card_limit_reached", ctx.teakUserId, {
      source: args.cardSource,
    });
  }
  return {
    operation: args.operation,
    results,
    failedIds,
    summary: {
      total: args.items.length,
      succeeded,
      failed: args.items.length - succeeded,
    },
  };
};

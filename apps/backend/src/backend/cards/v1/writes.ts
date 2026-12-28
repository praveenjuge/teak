import type { PublicApiOperationId } from "@teak/api/contract";
import {
  explainInvalidCardSource,
  normalizeCardSource,
} from "@teak/shared/cards/cardSource";
import {
  FILES_PENDING_CARD_SEGMENT,
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { PAGE_SNAPSHOT_ROLE } from "@teak/shared/cards/pageArchive";
import { isCardHidden } from "@teak/shared/cards/tags";
import { cardAppUrl } from "@teak/shared/web/webRoutes";
import { Clock, Effect } from "effect";
import { asGlobalFailure } from "../../../services/globalDatabase";
import { reprocessCardForUser } from "../../../workflows/cardProcessing/vault/reprocess";
import { changeSourceFor } from "../../auth/v1Caller";
import type { Doc } from "../../documents/model";
import { isDocumentId } from "../../reads/appApi";
import { appBaseUrl } from "../../reads/appUrl";
import { V1Error } from "../../reads/v1/envelope";
import { createUploadedCardForV1 } from "../../uploads/cards";
import { cards } from "../../vault/schema";
import { refuse } from "../../writes/context";
import { queueBackendEvent } from "../../writes/outbox";
import {
  inVault,
  type V1Write,
  type V1WriteScope,
  type V1Writes,
} from "../../writes/v1/call";
import { createCardForUser } from "../createCard";
import { permanentDeleteCard } from "../deleteCard";
import { type CardDoc, finishedCardDetail } from "../finish";
import { setCardFolders } from "../folderMembership";
import { readPinnedCards, reorderPinnedCards, setCardPinned } from "../pins";
import { readOwnCard } from "../reads";
import {
  type CardFieldEdit,
  updateCardField,
  updateCardFields,
} from "../updateCard";
import { executeBulkCards } from "./bulk";
import {
  loadCardLinks,
  serializeCard,
  serializeListCard,
} from "./cardSerialize";
import { idempotently, type KeepKey } from "./idempotency";
import {
  createCardPayload,
  explainCardTypeMismatch,
  explainInvalidTags,
  patchCardPayload,
} from "./payloads";

// The `/v1` card writes (`publicApi/http/cards.ts`, `pins.ts` and the
// mutations in `publicApi/cardsForUser.ts` and `publicApi/cards.ts`). A card
// in an answer is read once the write has committed.

const notFound = () => new V1Error(404, "NOT_FOUND", "Card not found");
const invalid = (message: string, code = "INVALID_INPUT") =>
  new V1Error(400, code, message);

/** A write to one card. */
export type CardCall = V1WriteScope & {
  readonly params: { readonly cardId: string };
};

const recordsChangeEvents = (call: V1WriteScope) => call.cardSource !== "web";

/**
 * `loadCard`: the caller's card for `{cardId}`, or the API's 404. Most
 * operations see only cards outside Trash.
 */
export const loadCard = Effect.fnUntraced(function* (
  call: CardCall,
  options: {
    includeDeleted?: boolean;
  } = {}
): Effect.fn.Return<CardDoc, V1Error> {
  const { cardId } = call.params;
  if (!isDocumentId(cardId)) {
    return yield* Effect.fail(notFound());
  }
  const card = yield* readOwnCard(call.read, cardId);
  if (!card || (card.isDeleted && !options.includeDeleted)) {
    return yield* Effect.fail(notFound());
  }
  return card;
});

const serializedCard = Effect.fn("v1.serializedCard")(function* (
  call: V1WriteScope,
  cardId: string
) {
  const card = yield* readOwnCard(call.read, cardId);
  if (!card) {
    return null;
  }
  return serializeCard(
    call.read.env,
    yield* finishedCardDetail(call.read, card),
    call.url,
    yield* Clock.currentTimeMillis,
    yield* loadCardLinks(call.read, card)
  );
});

export const cardAnswer = Effect.fn("v1.cardAnswer")(function* (
  call: V1WriteScope,
  cardId: string
) {
  const body = yield* serializedCard(call, cardId);
  if (!body) {
    return yield* Effect.fail(notFound());
  }
  return { status: 200, body };
});

/**
 * `acceptPendingPageSnapshot`: the extension's page snapshot for a save, when
 * it is one of the caller's own pending snapshot uploads; anything else is
 * ignored, so a bad snapshot never loses a save.
 */
const acceptPageSnapshots = Effect.fn("v1.acceptPageSnapshots")(function* (
  call: V1WriteScope,
  keys: readonly (string | undefined)[]
) {
  const prefix = `${filesCardKeyPrefix(
    parseFilesKeyPrefix(call.read.env.R2_KEY_PREFIX),
    call.prepare.teakUserId
  )}/${FILES_PENDING_CARD_SEGMENT}/${PAGE_SNAPSHOT_ROLE}/`;
  const accepted = new Set<string>();
  for (const key of keys) {
    if (
      !key ||
      key.length > 1024 ||
      !(key.startsWith(prefix) && key.length > prefix.length)
    ) {
      continue;
    }
    const { sql } = call.prepare.global;
    const owners = yield* asGlobalFailure(
      sql<{
        userId: string;
      }>`SELECT user_id AS "userId" FROM account_storage_objects WHERE key = ${key} LIMIT 2`
    );
    if (owners.length === 1 && owners[0]?.userId === call.prepare.teakUserId) {
      accepted.add(key);
    }
  }
  return accepted;
});

type CreateCardOutcome = Effect.Success<ReturnType<typeof createCardForUser>>;
type BulkCardsOutcome = Effect.Success<ReturnType<typeof executeBulkCards>>;

const normalizeTags = (tags?: string[]) => {
  if (!Array.isArray(tags)) {
    return;
  }
  const normalized = Array.from(
    new Set(tags.map((tag) => tag.trim()).filter(Boolean))
  );
  return normalized.length > 0 ? normalized : undefined;
};

/**
 * POST /v1/cards (`quickSaveForUser`, or `finalizeUploadedCardForUser` for
 * an uploaded file, whose answer carries no `card`).
 */
const createCard: V1Write<"createCard"> = Effect.fn("v1.createCard")(
  function* (call) {
    const parsed = createCardPayload(call.body);
    if ("error" in parsed) {
      return yield* Effect.fail(
        invalid(parsed.error, parsed.code ?? "INVALID_INPUT")
      );
    }
    const payload = parsed.payload;
    const idempotency = {
      idempotencyKey: call.idempotencyKey,
      operation: "createCard" as const,
      prepare: call.prepare,
      requestBody: payload,
      stores: call.stores,
    };
    if (payload.fileKey !== undefined) {
      const upload = payload;
      return yield* idempotently(
        idempotency,
        (keep) => createUploadedCardForV1(call, upload, keep),
        (cardId: string) =>
          Effect.succeed({
            appUrl: cardAppUrl(appBaseUrl(call.read.env, call.url), cardId),
            cardId,
            status: "created" as const,
          })
      );
    }
    const accepted = yield* acceptPageSnapshots(call, [
      payload.pageSnapshotKey,
    ]);
    return yield* idempotently(
      idempotency,
      (keep: KeepKey<CreateCardOutcome>) =>
        inVault(
          call,
          Effect.fnUntraced(function* (ctx) {
            const submittedContent = payload.content;
            const normalizedUrl = payload.url?.trim();
            const normalizedNotes =
              typeof payload.notes === "string"
                ? payload.notes.trim() || undefined
                : undefined;
            const normalizedTags = normalizeTags(payload.tags);
            const normalizedSource = payload.source?.trim() || undefined;
            const content = submittedContent ?? (normalizedUrl || undefined);
            if (
              content === undefined ||
              (payload.cardType !== "text" &&
                !normalizedUrl &&
                !submittedContent?.trim())
            ) {
              return yield* Effect.fail(
                refuse(
                  "INVALID_INPUT",
                  "Provide `content` or `url` to create a card"
                )
              );
            }
            const createError =
              explainInvalidTags(normalizedTags) ??
              explainInvalidCardSource(payload) ??
              explainCardTypeMismatch({
                cardType: payload.cardType,
                content: submittedContent,
                notes: normalizedNotes,
                tags: normalizedTags,
              });
            if (createError) {
              return yield* Effect.fail(refuse("INVALID_INPUT", createError));
            }
            const outcome = yield* createCardForUser(
              ctx,
              {
                content,
                metadata: normalizedSource
                  ? { source: normalizedSource }
                  : undefined,
                notes: normalizedNotes,
                ...(payload.pageSnapshotKey &&
                accepted.has(payload.pageSnapshotKey)
                  ? { pageSnapshotKey: payload.pageSnapshotKey }
                  : {}),
                ...normalizeCardSource(payload),
                tags: normalizedTags,
                type: payload.cardType ?? (normalizedUrl ? "link" : undefined),
                url: normalizedUrl,
              },
              {
                source: call.cardSource,
                trashedDuplicate: payload.trashedDuplicate,
              }
            );
            yield* keep(ctx, outcome);
            return outcome;
          })
        ),
      Effect.fnUntraced(function* (outcome) {
        const appUrl = cardAppUrl(
          appBaseUrl(call.read.env, call.url),
          outcome.cardId
        );
        if (outcome.outcome === "inTrash") {
          return { appUrl, cardId: outcome.cardId, status: "inTrash" as const };
        }
        return {
          appUrl,
          card: (yield* serializedCard(call, outcome.cardId)) ?? undefined,
          cardId: outcome.cardId,
          status: "created" as const,
          ...(outcome.outcome === "resaved" ? { resaved: true as const } : {}),
          ...(outcome.wasArchived ? { wasArchived: true as const } : {}),
          ...(outcome.wasTrashed ? { wasTrashed: true as const } : {}),
        };
      })
    );
  }
);

/** POST /v1/cards/bulk. */
const bulkCards: V1Write<"bulkCards"> = Effect.fn("v1.bulkCards")(
  function* (call) {
    const { items, operation } = call.body;
    const hasPermanentFlag = items.some(
      (item) => item !== null && typeof item === "object" && "permanent" in item
    );
    if (hasPermanentFlag) {
      return yield* Effect.fail(
        invalid(
          "Bulk operations do not support `permanent`. Use DELETE /v1/cards/:cardId?permanent=true for each card in Trash."
        )
      );
    }
    const accepted =
      operation === "create"
        ? yield* acceptPageSnapshots(
            call,
            items.map((item) =>
              item && typeof item === "object"
                ? ((item as Record<string, unknown>).pageSnapshotKey as
                    string | undefined)
                : undefined
            )
          )
        : new Set<string>();
    return yield* idempotently(
      {
        idempotencyKey: call.idempotencyKey,
        operation: "bulkCards",
        prepare: call.prepare,
        requestBody: { items, operation },
        stores: call.stores,
      },
      (keep: KeepKey<BulkCardsOutcome>) =>
        inVault(
          call,
          Effect.fnUntraced(function* (ctx) {
            const result = yield* executeBulkCards(ctx, {
              acceptedSnapshots: accepted,
              cardSource: call.cardSource,
              items: [...items],
              operation,
            });
            yield* keep(ctx, result);
            return result;
          })
        ),
      Effect.succeed
    );
  }
);

/** PUT /v1/cards/pinned/order. */
const reorderPins: V1Write<"reorderPinnedCards"> = Effect.fn("v1.reorderPins")(
  function* (call) {
    const { cardIds } = call.body;
    const pins = yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        yield* reorderPinnedCards(ctx, cardIds);
        const named = new Set<string>(cardIds);
        const kept = (yield* readPinnedCards(ctx)).filter(
          (card) => !isCardHidden(card) || named.has(card.id)
        );
        if (recordsChangeEvents(call)) {
          yield* queueBackendEvent(ctx, "card_pins_reordered", ctx.teakUserId, {
            count: kept.length,
            source: "api",
          });
        }
        return kept;
      })
    );
    const items: ReturnType<typeof serializeListCard>[] = [];
    for (const card of pins) {
      items.push(
        serializeListCard(
          call.read.env,
          yield* finishedCardDetail(call.read, card),
          call.url,
          yield* Clock.currentTimeMillis,
          new Set()
        )
      );
    }
    return { status: 200, body: { items } };
  }
);

/** PATCH /v1/cards/{cardId} (`patchCardForUser`). */
const updateCard: V1Write<"updateCard"> = Effect.fn("v1.updateCard")(
  function* (call) {
    const card = yield* loadCard(call);
    const parsed = patchCardPayload(call.body);
    if ("error" in parsed) {
      return yield* Effect.fail(
        invalid(parsed.error, parsed.code ?? "INVALID_INPUT")
      );
    }
    const patch = parsed.payload;
    if (
      patch.content !== undefined &&
      card.type !== "text" &&
      !patch.content.trim()
    ) {
      return yield* Effect.fail(
        invalid("Text content cannot be empty for this card type")
      );
    }
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        const edits: CardFieldEdit[] = (patch.removeAiTags ?? []).map(
          (tagToRemove) => ({ field: "removeAiTag" as const, tagToRemove })
        );
        for (const value of patch.removeColors ?? []) {
          edits.push({ field: "removeColor", value });
        }
        for (const value of patch.addColors ?? []) {
          edits.push({ field: "addColor", value });
        }
        if (patch.content !== undefined) {
          edits.push({ field: "content", value: patch.content });
        }
        for (const value of patch.tasks ?? []) {
          edits.push({ field: "task", value });
        }
        if (patch.url !== undefined) {
          edits.push({ field: "url", value: patch.url });
        }
        if (patch.metadataTitle !== undefined) {
          edits.push({ field: "metadataTitle", value: patch.metadataTitle });
        }
        if (patch.notes !== undefined) {
          edits.push({ field: "notes", value: patch.notes });
        }
        if (patch.tags !== undefined) {
          edits.push({ field: "tags", value: patch.tags });
        }
        if (edits.length > 0) {
          yield* updateCardFields(ctx, card.id, edits);
        }
        if (patch.isArchived !== undefined) {
          yield* updateCardField(
            ctx,
            {
              cardId: card.id,
              field: patch.isArchived ? "archive" : "unarchive",
            },
            { source: changeSourceFor(call.cardSource) }
          );
        }
        if (patch.folderIds !== undefined) {
          yield* setCardFolders(ctx, card.id, patch.folderIds);
        }
      })
    );
    return yield* cardAnswer(call, card.id);
  }
);

/** DELETE /v1/cards/{cardId}: to Trash, or for good with `permanent=true`. */
const deleteCard: V1Write<"deleteCard"> = Effect.fn("v1.deleteCard")(
  function* (call) {
    const { permanent = false } = call.query;
    const card = yield* loadCard(call, { includeDeleted: permanent });
    if (permanent && !card.isDeleted) {
      return yield* Effect.fail(
        new V1Error(
          409,
          "NOT_IN_TRASH",
          "Move the card to Trash before deleting it permanently"
        )
      );
    }
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        if (permanent) {
          yield* permanentDeleteCard(ctx, card.id, { requireTrashed: true });
        } else {
          yield* updateCardField(
            ctx,
            { cardId: card.id, field: "delete" },
            { source: changeSourceFor(call.cardSource) }
          );
        }
      })
    );
    return { status: 204, body: null };
  }
);

/** POST /v1/cards/{cardId}/restore (`restoreCardForUser`). */
const restoreCard: V1Write<"restoreCard"> = Effect.fn("v1.restoreCard")(
  function* (call) {
    const card = yield* loadCard(call, { includeDeleted: true });
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        if (card.isDeleted) {
          yield* updateCardField(ctx, { cardId: card.id, field: "restore" });
        }
      })
    );
    return { status: 204, body: null };
  }
);

/** POST and DELETE /v1/cards/{cardId}/done (`setCardDoneForUser`). */
const setDone = (done: boolean) =>
  Effect.fn("v1.setDone")(function* (call: CardCall) {
    const card = yield* loadCard(call, { includeDeleted: true });
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        yield* updateCardField(ctx, {
          cardId: card.id,
          field: done ? "done" : "undone",
        });
        if (
          recordsChangeEvents(call) &&
          (card.completedAt !== undefined) !== done
        ) {
          const after = yield* ctx.docs.get<Doc<"cards">>(cards, card.id);
          yield* queueBackendEvent(ctx, "card_done_toggled", ctx.teakUserId, {
            category:
              (
                after?.metadata as
                  { linkCategory?: { category?: string } } | undefined
              )?.linkCategory?.category ?? "none",
            done,
            source: "api",
          });
        }
      })
    );
    return yield* cardAnswer(call, card.id);
  });

/** PATCH /v1/cards/{cardId}/favorite. */
const setFavorite: V1Write<"setCardFavorite"> = Effect.fn("v1.setFavorite")(
  function* (call) {
    const card = yield* loadCard(call);
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        yield* updateCardField(ctx, {
          cardId: card.id,
          field: "isFavorited",
          value: call.body.isFavorited,
        });
      })
    );
    return yield* cardAnswer(call, card.id);
  }
);

/** PATCH /v1/cards/{cardId}/pin. */
const setPinned: V1Write<"setCardPinned"> = Effect.fn("v1.setPinned")(
  function* (call) {
    const card = yield* loadCard(call);
    yield* inVault(
      call,
      Effect.fnUntraced(function* (ctx) {
        const { changed } = yield* setCardPinned(
          ctx,
          card.id,
          call.body.isPinned
        );
        if (changed && recordsChangeEvents(call)) {
          yield* queueBackendEvent(ctx, "card_pin_toggled", ctx.teakUserId, {
            pinned: call.body.isPinned,
            source: "api",
          });
        }
      })
    );
    return yield* cardAnswer(call, card.id);
  }
);

/** POST /v1/cards/{cardId}/refresh: Refresh details (`reprocessCardForUser`). */
const refreshCard: V1Write<"refreshCard"> = Effect.fn("v1.refreshCard")(
  function* (call) {
    const card = yield* loadCard(call, { includeDeleted: true });
    const result = yield* inVault(call, (ctx) =>
      reprocessCardForUser(ctx, card.id)
    );
    return { status: 202, body: { ...result, status: "queued" } };
  }
);

/**
 * POST /v1/cards/{cardId}/opened: a Teak app opened the card, for
 * `sort=opened`. It moves no `updatedAt`, so `sort=updated` and the changes
 * feed don't count looking as editing.
 */
const recordCardOpened: V1Write<"recordCardOpened"> = Effect.fn(
  "v1.recordCardOpened"
)(function* (call) {
  const card = yield* loadCard(call);
  yield* inVault(
    call,
    Effect.fnUntraced(function* (ctx) {
      yield* ctx.docs.patch(cards, card.id, { openedAt: ctx.now });
    })
  );
  return { status: 204, body: null };
});

export const CARD_V1_WRITES: V1Writes = {
  createCard,
  bulkCards,
  refreshCard,
  reorderPinnedCards: reorderPins,
  updateCard,
  deleteCard,
  restoreCard,
  markCardDone: setDone(true),
  unmarkCardDone: setDone(false),
  setCardFavorite: setFavorite,
  setCardPinned: setPinned,
  recordCardOpened,
};

export const V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {
  createCard: "Failed to save card",
  bulkCards: "Failed to execute bulk operation",
};

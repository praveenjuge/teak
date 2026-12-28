import {
  type EmailAttachmentSkipReason,
  type EmailReceivedOutcome,
  resolveSizeBucket,
} from "@teak/shared/telemetry/analytics";
import { Effect } from "effect";
import type { Doc } from "../backend/documents/model";
import type { ReadError } from "../backend/reads/appApi";
import { inboundEmailReceipts } from "../backend/vault/schema";
import { refuse, type WriteContext } from "../backend/writes/context";
import {
  queueBackendEvent,
  queueObjectDeletion,
} from "../backend/writes/outbox";
import { uuidUnsafe } from "../services/crypto";

// Save by email's attachments in the vault: `inbound/attachmentClaims.ts`
// and the claim mutations of `inbound/ingest.ts`. Each attachment on a
// receipt is claimed by one finalize at a time; its card is recorded on the
// receipt in the write that creates it, so a retry never makes a second
// card. Also `queueInboundEmailEvent`'s events.

export const ATTACHMENT_CLAIM_TTL_MS = 2 * 60 * 1000;

export type ReceiptDoc = Doc<"inboundEmailReceipts">;
export type PendingAttachment = NonNullable<
  ReceiptDoc["pendingAttachments"]
>[number];

export interface EmailAttachmentClaim {
  claimToken: string;
  index: number;
  receiptId: string;
}

export const queueInboundEvent = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args:
    | { event: "email_received"; outcome: EmailReceivedOutcome }
    | { event: "email_attachment_skipped"; reason: EmailAttachmentSkipReason }
    | { event: "email_attachment_saved"; kind: string; sizeBytes: number }
): Effect.fn.Return<void> {
  if (args.event === "email_received") {
    yield* queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      outcome: args.outcome,
    });
  } else if (args.event === "email_attachment_skipped") {
    yield* queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      reason: args.reason,
    });
  } else {
    yield* queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      kind: args.kind,
      size_bucket: resolveSizeBucket(args.sizeBytes),
    });
  }
});

export const readReceipt = (ctx: WriteContext, receiptId: string) =>
  ctx.docs.get<ReceiptDoc>(inboundEmailReceipts, receiptId);

const loadAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  claim: EmailAttachmentClaim
) {
  const receipt = yield* readReceipt(ctx, claim.receiptId);
  const attachments = receipt?.pendingAttachments ?? [];
  const position = attachments.findIndex(
    (attachment) => attachment.index === claim.index
  );
  const attachment = attachments[position];
  if (!(receipt && attachment)) {
    return yield* Effect.fail(refuse("NOT_FOUND", "No such attachment"));
  }
  return { attachment, attachments, position, receipt };
});

export const checkEmailAttachmentClaim = Effect.fnUntraced(function* (
  ctx: WriteContext,
  claim: EmailAttachmentClaim
): Effect.fn.Return<string | null, ReadError> {
  const { attachment } = yield* loadAttachment(ctx, claim);
  if (attachment.state === "done" && attachment.cardId) {
    return attachment.cardId;
  }
  if (
    attachment.state !== "pending" ||
    attachment.claimToken !== claim.claimToken
  ) {
    return yield* Effect.fail(
      refuse("IN_PROGRESS", "Another finalize owns this attachment")
    );
  }
  return null;
});

export const completeEmailAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  claim: EmailAttachmentClaim,
  cardId: string
): Effect.fn.Return<void, ReadError> {
  const { attachments, position, receipt } = yield* loadAttachment(ctx, claim);
  const next = [...attachments];
  const {
    claimToken: _token,
    claimedAt: _at,
    ...rest
  } = attachments[position] as PendingAttachment;
  next[position] = { ...rest, cardId: cardId as never, state: "done" };
  yield* ctx.docs.patch(inboundEmailReceipts, receipt.id, {
    cardIds: [...receipt.cardIds, cardId],
    pendingAttachments: next,
  });
});

const updateAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  receipt: ReceiptDoc,
  index: number,
  change: Partial<PendingAttachment>
) {
  yield* ctx.docs.patch(inboundEmailReceipts, receipt.id, {
    pendingAttachments: (receipt.pendingAttachments ?? []).map((attachment) =>
      attachment.index === index
        ? (Object.fromEntries(
            Object.entries({ ...attachment, ...change }).filter(
              ([, value]) => value !== undefined
            )
          ) as PendingAttachment)
        : attachment
    ),
  });
});

export type ClaimResult =
  | { cardId: string; status: "saved" }
  | { status: "dropped" | "in_progress" }
  | {
      claimToken: string;
      fileName: string;
      mimeType: string;
      receiptId: string;
      size: number;
      status: "claimed";
      userId: string;
    };

export const claimEmailAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    claimToken,
    fileKey,
    index,
    receiptKey,
  }: { claimToken?: string; fileKey: string; index: number; receiptKey: string }
): Effect.fn.Return<ClaimResult, ReadError> {
  const receipt = yield* readReceipt(ctx, receiptKey);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (!(receipt && attachment && attachment.fileKey === fileKey)) {
    return yield* Effect.fail(
      refuse("NOT_FOUND", "No such attachment on this email")
    );
  }
  if (attachment.state === "done" && attachment.cardId) {
    return { cardId: attachment.cardId, status: "saved" };
  }
  if (attachment.state === "dropped") {
    return { status: "dropped" };
  }
  if (
    attachment.state === "pending" &&
    attachment.claimToken !== claimToken &&
    (attachment.claimedAt ?? 0) > ctx.now - ATTACHMENT_CLAIM_TTL_MS
  ) {
    return { status: "in_progress" };
  }
  const token = uuidUnsafe();
  yield* updateAttachment(ctx, receipt, index, {
    claimToken: token,
    claimedAt: ctx.now,
    state: "pending",
  });
  return {
    claimToken: token,
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    receiptId: receipt.id,
    size: attachment.size,
    status: "claimed",
    userId: ctx.teakUserId,
  };
});

export const releaseEmailAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { claimToken, index, receiptId }: EmailAttachmentClaim
): Effect.fn.Return<null> {
  const receipt = yield* readReceipt(ctx, receiptId);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (receipt && attachment?.claimToken === claimToken) {
    yield* updateAttachment(ctx, receipt, index, {
      claimToken: undefined,
      claimedAt: undefined,
      state: "unclaimed",
    });
  }
  return null;
});

/**
 * `dropEmailAttachment`: one that won't be saved (the card limit, or a file
 * that isn't what it said): its upload is deleted and it's never retried.
 */
export const dropEmailAttachment = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    claimToken,
    index,
    reason,
    receiptId,
  }: EmailAttachmentClaim & { reason: EmailAttachmentSkipReason }
): Effect.fn.Return<null> {
  const receipt = yield* readReceipt(ctx, receiptId);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (!(receipt && attachment?.claimToken === claimToken)) {
    return null;
  }
  yield* updateAttachment(ctx, receipt, index, {
    claimToken: undefined,
    claimedAt: undefined,
    state: "dropped",
  });
  yield* queueObjectDeletion(ctx, attachment.fileKey);
  yield* queueInboundEvent(ctx, { event: "email_attachment_skipped", reason });
  return null;
});

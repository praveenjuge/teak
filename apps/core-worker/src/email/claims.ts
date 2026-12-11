import type { Doc } from "@teak/api/appApi/model";
import {
  type EmailAttachmentSkipReason,
  type EmailReceivedOutcome,
  resolveSizeBucket,
} from "@teak/shared/analytics";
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

/** `queueInboundEmailEvent`, as `recordInboundEmailEvent` words each. */
export const queueInboundEvent = (
  ctx: WriteContext,
  args:
    | { event: "email_received"; outcome: EmailReceivedOutcome }
    | { event: "email_attachment_skipped"; reason: EmailAttachmentSkipReason }
    | { event: "email_attachment_saved"; kind: string; sizeBytes: number }
): void => {
  if (args.event === "email_received") {
    queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      outcome: args.outcome,
    });
  } else if (args.event === "email_attachment_skipped") {
    queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      reason: args.reason,
    });
  } else {
    queueBackendEvent(ctx, args.event, ctx.teakUserId, {
      kind: args.kind,
      size_bucket: resolveSizeBucket(args.sizeBytes),
    });
  }
};

export const readReceipt = (ctx: WriteContext, receiptId: string) =>
  ctx.docs.get<ReceiptDoc>(inboundEmailReceipts, receiptId);

const loadAttachment = (ctx: WriteContext, claim: EmailAttachmentClaim) => {
  const receipt = readReceipt(ctx, claim.receiptId);
  const attachments = receipt?.pendingAttachments ?? [];
  const position = attachments.findIndex(
    (attachment) => attachment.index === claim.index
  );
  const attachment = attachments[position];
  if (!(receipt && attachment)) {
    throw refuse("NOT_FOUND", "No such attachment");
  }
  return { attachment, attachments, position, receipt };
};

/**
 * `checkEmailAttachmentClaim`: the attachment's card when it has one, null
 * while this claim still holds it; another finalize's hold is refused.
 */
export const checkEmailAttachmentClaim = (
  ctx: WriteContext,
  claim: EmailAttachmentClaim
): string | null => {
  const { attachment } = loadAttachment(ctx, claim);
  if (attachment.state === "done" && attachment.cardId) {
    return attachment.cardId;
  }
  if (
    attachment.state !== "pending" ||
    attachment.claimToken !== claim.claimToken
  ) {
    throw refuse("IN_PROGRESS", "Another finalize owns this attachment");
  }
  return null;
};

/** `completeEmailAttachment`: done, with its card, in the card's write. */
export const completeEmailAttachment = (
  ctx: WriteContext,
  claim: EmailAttachmentClaim,
  cardId: string
): void => {
  const { attachments, position, receipt } = loadAttachment(ctx, claim);
  const next = [...attachments];
  const {
    claimToken: _token,
    claimedAt: _at,
    ...rest
  } = attachments[position] as PendingAttachment;
  next[position] = { ...rest, cardId: cardId as never, state: "done" };
  ctx.docs.patch(inboundEmailReceipts, receipt._id, {
    cardIds: [...receipt.cardIds, cardId],
    pendingAttachments: next,
  });
};

/** One attachment changed; a field set to undefined is dropped. */
const updateAttachment = (
  ctx: WriteContext,
  receipt: ReceiptDoc,
  index: number,
  change: Partial<PendingAttachment>
) => {
  ctx.docs.patch(inboundEmailReceipts, receipt._id, {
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
};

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

/**
 * `claimEmailAttachment`: takes the one claim on an uploaded attachment. A
 * claim older than two minutes is taken over; a retry scheduled for the card
 * limit's refill passes its own token back.
 */
export const claimEmailAttachment = (
  ctx: WriteContext,
  {
    claimToken,
    fileKey,
    index,
    receiptKey,
  }: { claimToken?: string; fileKey: string; index: number; receiptKey: string }
): ClaimResult => {
  const receipt = readReceipt(ctx, receiptKey);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (!(receipt && attachment && attachment.fileKey === fileKey)) {
    throw refuse("NOT_FOUND", "No such attachment on this email");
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
  updateAttachment(ctx, receipt, index, {
    claimToken: token,
    claimedAt: ctx.now,
    state: "pending",
  });
  return {
    claimToken: token,
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    receiptId: receipt._id,
    size: attachment.size,
    status: "claimed",
    userId: ctx.teakUserId,
  };
};

/** `releaseEmailAttachment`: gives a claim back after a failure before its card. */
export const releaseEmailAttachment = (
  ctx: WriteContext,
  { claimToken, index, receiptId }: EmailAttachmentClaim
): null => {
  const receipt = readReceipt(ctx, receiptId);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (receipt && attachment?.claimToken === claimToken) {
    updateAttachment(ctx, receipt, index, {
      claimToken: undefined,
      claimedAt: undefined,
      state: "unclaimed",
    });
  }
  return null;
};

/**
 * `dropEmailAttachment`: one that won't be saved (the card limit, or a file
 * that isn't what it said): its upload is deleted and it's never retried.
 */
export const dropEmailAttachment = (
  ctx: WriteContext,
  {
    claimToken,
    index,
    reason,
    receiptId,
  }: EmailAttachmentClaim & { reason: EmailAttachmentSkipReason }
): null => {
  const receipt = readReceipt(ctx, receiptId);
  const attachment = receipt?.pendingAttachments?.find(
    (pending) => pending.index === index
  );
  if (!(receipt && attachment?.claimToken === claimToken)) {
    return null;
  }
  updateAttachment(ctx, receipt, index, {
    claimToken: undefined,
    claimedAt: undefined,
    state: "dropped",
  });
  queueObjectDeletion(ctx, attachment.fileKey);
  queueInboundEvent(ctx, { event: "email_attachment_skipped", reason });
  return null;
};

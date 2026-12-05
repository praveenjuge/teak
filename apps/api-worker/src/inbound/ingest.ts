import type { Doc } from "@teak/convex/_generated/dataModel";
import type { EmailAttachmentSkipReason } from "@teak/convex/shared/analytics";
import { CARD_ERROR_CODES } from "@teak/convex/shared/constants";
import {
  type EmailCardPlan,
  planEmailCards,
} from "@teak/convex/shared/emailContent";
import { inferFileFormat } from "@teak/convex/shared/fileFormats";
import {
  type InboundEmail,
  inboundMessageKey,
} from "@teak/convex/shared/inboundEmail";
import { normalizeIdentityEmail } from "@teak/convex/shared/workosIds";
import { desc, eq, lt } from "drizzle-orm";
import type { BackgroundContext } from "../background/context";
import { type DispatchRow, registerDispatchKind } from "../background/dispatch";
import { inboundEmailSettings, users } from "../global/schema";
import type { GlobalDb } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { inboundEmailReceipts } from "../vault/schema";
import { createCardForUser } from "../writes/cards/createCard";
import { errorCode, type WriteContext } from "../writes/context";
import { insertDispatch, queueBackendEvent } from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";
import { finalizeForUser } from "../writes/uploads/finalize";
import {
  planPendingUpload,
  registerPendingUpload,
  signPendingUpload,
} from "../writes/uploads/mint";
import {
  ATTACHMENT_CLAIM_TTL_MS,
  claimEmailAttachment,
  dropEmailAttachment,
  type PendingAttachment,
  queueInboundEvent,
  type ReceiptDoc,
  releaseEmailAttachment,
} from "./claims";

// Save by email in a vault: `inbound/ingest.ts` and the finalize of
// `inbound/http.ts`. `findSender` matches the verified sender to the one
// live account whose sign-in address it is, with Save by email on (D1).
// `ingestEmail` saves one email in its sender's vault: its body card, and a
// pending upload for each attachment the Core Worker then PUTs and
// finalizes; a redelivered email answers its receipt again. Each answer is
// the HTTP status and body Convex's route gives, for the Core Worker's
// email handler (src/inbound/serve.ts carries it there).

export const EMAIL_TAG = "email";
const MAX_ATTACHMENTS = 50;
const MAX_SENDER_ROWS = 20;
/** Receipts are kept this long: well past any sender's redelivery. */
export const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 200;
// Follow-ups for a claim another finalize holds, or for a failed scheduled
// finalize; every retry of one attachment, rate-limit waits included.
const MAX_FOLLOW_UPS = 3;
const MAX_SCHEDULED_RETRIES = 30;
const RETRY_KIND = "retryEmailAttachment";

/** An answer as Convex's route gives it. */
export interface InboundAnswer {
  body: unknown;
  headers?: Record<string, string>;
  status: number;
}

const answer = (
  status: number,
  body: unknown,
  headers?: Record<string, string>
): InboundAnswer => ({ status, body, ...(headers ? { headers } : {}) });

/**
 * The receipt key the Core Worker hands back with each attachment: the
 * receipt names its vault, since the finalize call names no one else.
 */
export const receiptKeyOf = (teakUserId: string, receiptId: string) =>
  `${teakUserId}:${receiptId}`;

export const parseReceiptKey = (
  key: string
): { receiptId: string; teakUserId: string } | null => {
  const at = key.lastIndexOf(":");
  return at > 0
    ? { teakUserId: key.slice(0, at), receiptId: key.slice(at + 1) }
    : null;
};

/** `readInboundSettings`. */
const readSettings = async (global: GlobalDb, userId: string) => {
  const rows = documentsFrom<Doc<"inboundEmailSettings">>(
    inboundEmailSettings,
    await global
      .select()
      .from(inboundEmailSettings)
      .where(eq(inboundEmailSettings.userId, userId))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

/** `findSender`: the account mail from `email` saves to, or null. */
export const findSender = async (
  global: GlobalDb,
  email: string
): Promise<string | null> => {
  // A deleted account keeps its row and its email; only the live one counts,
  // and two live ones are ambiguous. Newest first, as Convex's index reads.
  const live = documentsFrom<Doc<"users">>(
    users,
    await global
      .select()
      .from(users)
      .where(eq(users.email, normalizeIdentityEmail(email)))
      .orderBy(desc(users.creationTime))
      .limit(MAX_SENDER_ROWS)
      .values()
  ).filter(
    (row) => row.deletedAt === undefined && row.workosDeletedAt === undefined
  );
  const user = live.length === 1 ? live[0] : undefined;
  if (!user?.emailVerified) {
    return null;
  }
  return (await readSettings(global, user.teakUserId))?.enabled
    ? user.teakUserId
    : null;
};

// What upload validation says about a file Teak won't take. Any other error
// fails the email, so the sender retries.
const FILE_SKIP_REASONS: Record<string, "format" | "size"> = {
  CONTENT_TOO_LARGE: "size",
  FILE_TOO_LARGE: "size",
  INVALID_INPUT: "format",
  INVALID_UTF8: "format",
  TYPE_MISMATCH: "format",
};

type IngestStatus = "saved" | "duplicate" | "dropped" | "empty";

interface Ingested {
  /** Whether the pending keys are new, so registered as the owner's first. */
  fresh: boolean;
  receiptId: string | null;
  status: IngestStatus;
  /** Uploads to sign: every one for a new email, the unfinished on a repeat. */
  uploads: PendingAttachment[];
}

const createBodyCard = (
  ctx: WriteContext,
  plan: Exclude<EmailCardPlan, { kind: "empty" }>
) =>
  createCardForUser(
    ctx,
    plan.kind === "link"
      ? {
          content: plan.url,
          metadata: { source: "email" },
          ...(plan.notes ? { notes: plan.notes } : {}),
          tags: [EMAIL_TAG],
          type: "link",
          url: plan.url,
        }
      : {
          content: plan.markdown,
          metadata: { source: "email" },
          tags: [EMAIL_TAG],
          type: "text",
        },
    // An email with words around its link keeps them as a new card's notes;
    // only a bare link moves an existing card to the top.
    {
      source: "email",
      ...(plan.kind === "link" && plan.notes ? { skipResave: true } : {}),
    }
  ).cardId;

/** `ingestEmail`, in the vault: the receipt, the body card, the uploads. */
const ingestWrite = (
  ctx: WriteContext,
  {
    attachments,
    messageKey,
    plan,
  }: {
    attachments: InboundEmail["attachments"];
    messageKey: string;
    plan: EmailCardPlan;
  }
): Ingested => {
  const [existing] = ctx.docs.decode<ReceiptDoc>(
    inboundEmailReceipts,
    ctx.docs
      .select(inboundEmailReceipts)
      .where(eq(inboundEmailReceipts.messageKey, messageKey))
      .limit(1)
      .values()
  );
  if (existing) {
    queueInboundEvent(ctx, { event: "email_received", outcome: "duplicate" });
    const uploads = (existing.pendingAttachments ?? []).filter(
      (attachment) =>
        attachment.state !== "done" && attachment.state !== "dropped"
    );
    return {
      fresh: false,
      receiptId: uploads.length > 0 ? existing._id : null,
      status: "duplicate",
      uploads,
    };
  }
  const receipt = (
    outcome: ReceiptDoc["outcome"],
    cardIds: string[],
    pendingAttachments: PendingAttachment[] = []
  ) =>
    ctx.docs.insert(inboundEmailReceipts, {
      cardIds,
      createdAt: ctx.now,
      messageKey,
      outcome,
      userId: ctx.teakUserId,
      ...(pendingAttachments.length ? { pendingAttachments } : {}),
    });
  const dropped = (): Ingested => ({
    fresh: true,
    receiptId: null,
    status: "dropped",
    uploads: [],
  });

  if (!spendLimit(ctx, "inboundEmailPerAccount", { key: ctx.teakUserId }).ok) {
    receipt("dropped_rate", []);
    queueInboundEvent(ctx, {
      event: "email_received",
      outcome: "dropped_rate",
    });
    return dropped();
  }

  const cardIds: string[] = [];
  if (plan.kind !== "empty") {
    try {
      cardIds.push(ctx.savepoint(() => createBodyCard(ctx, plan)));
    } catch (error) {
      if (errorCode(error) !== CARD_ERROR_CODES.CARD_LIMIT_REACHED) {
        // RATE_LIMITED included: nothing is kept, and the sender retries.
        throw error;
      }
      receipt("dropped_limit", []);
      queueInboundEvent(ctx, {
        event: "email_received",
        outcome: "dropped_limit",
      });
      queueBackendEvent(ctx, "card_limit_reached", ctx.teakUserId, {
        source: "email",
      });
      return dropped();
    }
  }

  const pending: PendingAttachment[] = [];
  let atLimit = false;
  const skip = (reason: EmailAttachmentSkipReason) =>
    queueInboundEvent(ctx, { event: "email_attachment_skipped", reason });
  for (const attachment of attachments.slice(0, MAX_ATTACHMENTS)) {
    if (atLimit) {
      skip("limit");
      continue;
    }
    try {
      const planned = planPendingUpload(ctx, {
        fileName: attachment.fileName,
        fileSize: attachment.size,
        mimeType: attachment.mimeType,
      });
      pending.push({
        fileKey: planned.key,
        fileName: planned.fileName,
        index: attachment.index,
        mimeType: attachment.mimeType,
        size: attachment.size,
        state: "unclaimed",
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === CARD_ERROR_CODES.CARD_LIMIT_REACHED) {
        atLimit = true;
        skip("limit");
      } else if (code && code in FILE_SKIP_REASONS) {
        skip(FILE_SKIP_REASONS[code] as "format" | "size");
      } else {
        throw error;
      }
    }
  }

  const saved = cardIds.length > 0 || pending.length > 0;
  const receiptId = receipt(saved ? "saved" : "empty", cardIds, pending);
  queueInboundEvent(ctx, {
    event: "email_received",
    outcome: saved ? "saved" : "empty",
  });
  return {
    fresh: true,
    receiptId: pending.length > 0 ? receiptId : null,
    status: saved ? "saved" : "empty",
    uploads: pending,
  };
};

/**
 * Saves one verified email in its sender's vault (the vault this runs in),
 * and answers as Convex's `POST /inbound/email` does after `findSender`.
 */
export const ingestEmail = async (
  bg: BackgroundContext,
  email: InboundEmail
): Promise<InboundAnswer> => {
  const userId = bg.teakUserId;
  const settings = await readSettings(bg.stores.global, userId);
  if (!settings?.enabled) {
    return answer(404, { error: "unknown_sender" });
  }
  const messageKey = await inboundMessageKey(userId, email);
  const plan = planEmailCards({
    html: email.html,
    subject: email.subjectLine,
    text: email.text,
  });
  try {
    const ingested = await bg.write((ctx) =>
      ingestWrite(ctx, { attachments: email.attachments, messageKey, plan })
    );
    if (ingested.status !== "duplicate") {
      await bg.stores.global
        .update(inboundEmailSettings)
        .set({ lastReceivedAt: bg.now() })
        .where(eq(inboundEmailSettings.id, settings._id));
    }
    if (ingested.fresh) {
      for (const upload of ingested.uploads) {
        await registerPendingUpload(bg, upload.fileKey);
      }
    }
    const uploads = await Promise.all(
      ingested.uploads.map(async (upload) => {
        const signed = await signPendingUpload(bg.env, {
          fileSize: upload.size,
          key: upload.fileKey,
          mimeType: upload.mimeType,
        });
        return {
          fileKey: signed.fileKey,
          index: upload.index,
          uploadUrl: signed.uploadUrl,
        };
      })
    );
    return answer(200, {
      receiptKey: ingested.receiptId
        ? receiptKeyOf(userId, ingested.receiptId)
        : null,
      status: ingested.status,
      uploads,
    });
  } catch (error) {
    const code = errorCode(error);
    if (code === CARD_ERROR_CODES.RATE_LIMITED) {
      await bg.write((ctx) =>
        queueInboundEvent(ctx, {
          event: "email_received",
          outcome: "deferred_rate",
        })
      );
      const retryAt = (error as { data?: { retryAt?: number } }).data?.retryAt;
      const retryAfter = Math.max(
        1,
        Math.ceil(((retryAt ?? bg.now()) - bg.now()) / 1000)
      );
      return answer(
        503,
        { error: "rate_limited" },
        { "retry-after": String(retryAfter) }
      );
    }
    console.error("inbound_email_failed", {
      code: code ?? (error instanceof Error ? error.name : "unknown"),
    });
    return answer(500, { error: "failed" });
  }
};

export interface FinalizeAttachmentArgs {
  attempt?: number;
  claimToken?: string;
  fileKey: string;
  index: number;
  receiptId: string;
  retries?: number;
  size?: number;
}

type FinalizeOutcome =
  | { cardId: string; status: "saved" }
  | { status: "dropped" | "in_progress" | "scheduled" | "skipped" };

const dropReasonFor = (
  code: string | null
): "format" | "limit" | "size" | null => {
  if (code === CARD_ERROR_CODES.CARD_LIMIT_REACHED) {
    return "limit";
  }
  if (code === "FILE_TOO_LARGE") {
    return "size";
  }
  return code ? "format" : null;
};

/** Schedules a finalize of the attachment `delayMs` from now. */
const scheduleRetry = (
  bg: BackgroundContext,
  delayMs: number,
  args: FinalizeAttachmentArgs
) =>
  bg.write((ctx) =>
    insertDispatch(ctx, {
      delayMs: Math.max(0, delayMs),
      key: `${RETRY_KIND}:${args.receiptId}:${args.index}`,
      kind: RETRY_KIND,
      params: args,
    })
  );

/**
 * `followUp`: another finalize holds the attachment. If it dies unfinished,
 * its claim goes stale and a follow-up takes it over.
 */
const followUp = async (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs
): Promise<FinalizeOutcome> => {
  const attempt = (args.attempt ?? 0) + 1;
  const retries = (args.retries ?? 0) + 1;
  if (attempt <= MAX_FOLLOW_UPS && retries <= MAX_SCHEDULED_RETRIES) {
    const { claimToken: _held, ...rest } = args;
    await scheduleRetry(bg, ATTACHMENT_CLAIM_TTL_MS + 1000, {
      ...rest,
      attempt,
      retries,
    });
  }
  return { status: "in_progress" };
};

/** `finalizeAttachment`: one uploaded attachment becomes a card. */
export const finalizeAttachment = async (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs
): Promise<FinalizeOutcome> => {
  const claim = await bg.write((ctx) =>
    claimEmailAttachment(ctx, {
      ...(args.claimToken ? { claimToken: args.claimToken } : {}),
      fileKey: args.fileKey,
      index: args.index,
      receiptKey: args.receiptId,
    })
  );
  if (claim.status === "in_progress") {
    return await followUp(bg, args);
  }
  if (claim.status !== "claimed") {
    return claim;
  }
  const held = {
    claimToken: claim.claimToken,
    index: args.index,
    receiptId: claim.receiptId,
  };
  const format = inferFileFormat({ fileName: claim.fileName });
  try {
    const { cardId } = await finalizeForUser(bg, {
      cardType: format?.cardType,
      destinationObjectId: `email-${claim.receiptId}-${args.index}`,
      emailAttachment: held,
      fileKey: args.fileKey,
      fileName: claim.fileName,
      fileSize: args.size ?? claim.size,
      fileType: claim.mimeType,
      source: "email",
      tags: [EMAIL_TAG],
    });
    await bg.write((ctx) =>
      queueInboundEvent(ctx, {
        event: "email_attachment_saved",
        kind: format?.kind ?? "other",
        sizeBytes: args.size ?? claim.size,
      })
    );
    return { cardId, status: "saved" };
  } catch (error) {
    const code = errorCode(error);
    if (code === "IN_PROGRESS") {
      return await followUp(bg, args);
    }
    if (code === CARD_ERROR_CODES.RATE_LIMITED) {
      const retries = (args.retries ?? 0) + 1;
      if (retries > MAX_SCHEDULED_RETRIES) {
        // Out of retries; a redelivery of the email can still take it over.
        await bg.write((ctx) => releaseEmailAttachment(ctx, held));
        return { status: "in_progress" };
      }
      // The card bucket refills within a minute; the object stays pending.
      const retryAt = (error as { data?: { retryAt?: number } }).data?.retryAt;
      await scheduleRetry(bg, (retryAt ?? bg.now() + 60_000) - bg.now(), {
        ...args,
        attempt: 0,
        claimToken: claim.claimToken,
        retries,
      });
      return { status: "scheduled" };
    }
    const dropReason = dropReasonFor(code);
    if (dropReason) {
      await bg.write((ctx) =>
        dropEmailAttachment(ctx, { ...held, reason: dropReason })
      );
      return { status: dropReason === "limit" ? "dropped" : "skipped" };
    }
    await bg.write((ctx) => releaseEmailAttachment(ctx, held));
    throw error;
  }
};

/**
 * Convex's `inboundEmailAttachment` route after its checks: the finalize's
 * outcome, 202 while it waits.
 */
export const finalizeAttachmentAnswer = async (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs
): Promise<InboundAnswer> => {
  try {
    const outcome = await finalizeAttachment(bg, args);
    return answer(
      outcome.status === "in_progress" || outcome.status === "scheduled"
        ? 202
        : 200,
      outcome
    );
  } catch (error) {
    const code = errorCode(error);
    if (code === "NOT_FOUND") {
      return answer(404, { error: "unknown_attachment" });
    }
    console.error("inbound_attachment_failed", {
      code: code ?? (error instanceof Error ? error.name : "unknown"),
    });
    return answer(500, { error: "failed" });
  }
};

// `retryEmailAttachment`: a scheduled finalize, as an outbox call the vault
// makes when it is due. A failure gets the same bounded follow-ups; the row
// itself is never retried.
registerDispatchKind(RETRY_KIND, {
  delivery: "call",
  run: async (bg: BackgroundContext, row: Pick<DispatchRow, "params">) => {
    const args = row.params as unknown as FinalizeAttachmentArgs;
    try {
      await finalizeAttachment(bg, args);
    } catch (error) {
      console.error("inbound_attachment_retry_failed", {
        attempt: args.attempt ?? 0,
        code:
          errorCode(error) ?? (error instanceof Error ? error.name : "unknown"),
      });
      await followUp(bg, args);
    }
  },
});

/** `pruneReceipts`: one page of receipts past their retention. */
export const pruneInboundReceipts = (
  ctx: WriteContext
): { deleted: number; hasMore: boolean } => {
  const expired = ctx.vault
    .select({ id: inboundEmailReceipts.id })
    .from(inboundEmailReceipts)
    .where(lt(inboundEmailReceipts.createdAt, ctx.now - RECEIPT_RETENTION_MS))
    .limit(PRUNE_BATCH)
    .all();
  for (const { id } of expired) {
    ctx.docs.delete(inboundEmailReceipts, id);
  }
  return { deleted: expired.length, hasMore: expired.length === PRUNE_BATCH };
};

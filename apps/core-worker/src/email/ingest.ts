import type { Doc } from "@teak/api/appApi/model";
import type { EmailAttachmentSkipReason } from "@teak/shared/analytics";
import { CARD_ERROR_CODES } from "@teak/shared/constants";
import { inferFileFormat } from "@teak/shared/fileFormats";
import type { InboundEmail } from "@teak/shared/inboundEmail";
import { normalizeIdentityEmail } from "@teak/shared/workosIds";
import { Effect, Result } from "effect";
import { thrownBy } from "../backend/background/causeMessage";
import type { BackgroundContext } from "../backend/background/context";
import {
  type DispatchRow,
  registerDispatchKind,
} from "../backend/background/dispatch";
import { createCardForUser } from "../backend/cards/createCard";
import { inboundEmailSettings, users } from "../backend/global/schema";
import type { GlobalDb } from "../backend/reads/context";
import { documentsOfRows } from "../backend/reads/documents";
import { finalizeUpload } from "../backend/uploads/finalize";
import {
  pendingUploadRegistered,
  planPendingUpload,
} from "../backend/uploads/mint";
import { inboundEmailReceipts } from "../backend/vault/schema";
import { vaultRows } from "../backend/vault/vaultSql";
import { errorCode, type WriteContext } from "../backend/writes/context";
import { insertDispatch, queueBackendEvent } from "../backend/writes/outbox";
import { spendLimit } from "../backend/writes/rateLimits";
import { sha256Hex } from "../services/crypto";
import {
  asGlobalFailure,
  type GlobalDatabaseFailed,
} from "../services/globalDatabase";
import {
  ATTACHMENT_CLAIM_TTL_MS,
  claimEmailAttachment,
  dropEmailAttachment,
  type PendingAttachment,
  queueInboundEvent,
  type ReceiptDoc,
  releaseEmailAttachment,
} from "./claims";
import { type EmailCardPlan, planEmailCards } from "./emailContent";

export const EMAIL_TAG = "email";
const MAX_ATTACHMENTS = 50;
const MAX_SENDER_ROWS = 20;
export const RECEIPT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_BATCH = 200;
// Follow-ups for a claim another finalize holds, or for a failed scheduled
// finalize; every retry of one attachment, rate-limit waits included.
const MAX_FOLLOW_UPS = 3;
const MAX_SCHEDULED_RETRIES = 30;
const RETRY_KIND = "retryEmailAttachment";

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

const readSettings = (global: GlobalDb, userId: string) =>
  asGlobalFailure(
    global.sql`SELECT * FROM inbound_email_settings WHERE user_id = ${userId} LIMIT 2`
  ).pipe(
    Effect.flatMap((found) => {
      const rows = documentsOfRows<Doc<"inboundEmailSettings">>(
        inboundEmailSettings,
        found
      );
      return rows.length > 1
        ? Effect.die(new Error("unique() query returned more than one result"))
        : Effect.succeed(rows[0] ?? null);
    })
  );

/** The live, verified account an address belongs to, with Save by email on. */
export const findSender = Effect.fn("email.findSender")(function* (
  global: GlobalDb,
  email: string
): Effect.fn.Return<string | null, GlobalDatabaseFailed> {
  // A deleted account keeps its row and its email; only the live one counts,
  // and two live ones are ambiguous. Newest first.
  const rows = yield* asGlobalFailure(
    global.sql`SELECT * FROM users WHERE email = ${normalizeIdentityEmail(email)} ORDER BY creation_time DESC LIMIT ${MAX_SENDER_ROWS}`
  );
  const live = documentsOfRows<Doc<"users">>(users, rows).filter(
    (row) => row.deletedAt === undefined && row.workosDeletedAt === undefined
  );
  const user = live.length === 1 ? live[0] : undefined;
  if (!user?.emailVerified) {
    return null;
  }
  return (yield* readSettings(global, user.teakUserId))?.enabled
    ? user.teakUserId
    : null;
});

/** A failure's error code, and a name for the log when it has none. */
const failureCode = (error: unknown) =>
  errorCode(error) ?? (error instanceof Error ? error.name : "unknown");

const retryAtOf = (error: unknown) =>
  (error as { data?: { retryAt?: number } }).data?.retryAt;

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
  fresh: boolean;
  receiptId: string | null;
  status: IngestStatus;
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
  const [existing] = ctx.docs.all<ReceiptDoc>(
    inboundEmailReceipts,
    ctx.docs.sql`WHERE message_key = ${messageKey} LIMIT 1`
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
    const attempt = Result.try(() =>
      cardIds.push(ctx.savepoint(() => createBodyCard(ctx, plan)))
    );
    if (Result.isFailure(attempt)) {
      const error = attempt.failure;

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
    const result = Result.try(() =>
      planPendingUpload(ctx, {
        fileName: attachment.fileName,
        fileSize: attachment.size,
        mimeType: attachment.mimeType,
      })
    );
    if (Result.isSuccess(result)) {
      const planned = result.success;
      pending.push({
        fileKey: planned.key,
        fileName: planned.fileName,
        index: attachment.index,
        mimeType: attachment.mimeType,
        size: attachment.size,
        state: "unclaimed",
      });
    } else {
      const error = result.failure;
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
 * One key per delivered email, so a redelivery is recognized: its Message-ID,
 * or, without one, its sender, Date, subject and body. A later resend of the
 * same thing has a new Date and is saved again.
 */
const inboundMessageKey = Effect.fnUntraced(function* (
  userId: string,
  email: InboundEmail
) {
  return yield* sha256Hex(
    email.messageId
      ? `${userId}\nmessage-id\n${email.messageId}`
      : [
          userId,
          "fallback",
          email.from,
          email.date ?? "",
          email.subjectLine,
          yield* sha256Hex(`${email.text ?? ""}\n${email.html ?? ""}`),
        ].join("\n")
  );
});

/** One email into the sender's vault: its cards, its pending attachments. */
export const ingestEmail = Effect.fn("email.ingest")(function* (
  bg: BackgroundContext,
  email: InboundEmail
) {
  const userId = bg.teakUserId;
  const settings = yield* readSettings(bg.stores.global, userId).pipe(
    Effect.orDie
  );
  if (!settings?.enabled) {
    return answer(404, { error: "unknown_sender" });
  }
  const messageKey = yield* inboundMessageKey(userId, email);
  const plan = planEmailCards({
    html: email.html,
    subject: email.subjectLine,
    text: email.text,
  });
  return yield* Effect.gen(function* () {
    const ingested = yield* bg.writing((ctx) =>
      ingestWrite(ctx, { attachments: email.attachments, messageKey, plan })
    );
    if (ingested.status !== "duplicate") {
      yield* asGlobalFailure(
        bg.stores.global
          .sql`UPDATE inbound_email_settings SET last_received_at = ${bg.now()} WHERE id = ${settings._id}`
      );
    }
    if (ingested.fresh) {
      for (const upload of ingested.uploads) {
        yield* pendingUploadRegistered(bg, upload.fileKey);
      }
    }
    const uploads = ingested.uploads.map((upload) => ({
      fileKey: upload.fileKey,
      index: upload.index,
    }));
    return answer(200, {
      receiptKey: ingested.receiptId
        ? receiptKeyOf(userId, ingested.receiptId)
        : null,
      status: ingested.status,
      uploads,
    });
  }).pipe(
    // A refusal thrown in a write is a defect; both answer the same.
    Effect.catchCause((cause) => {
      const error = thrownBy(cause);
      if (errorCode(error) === CARD_ERROR_CODES.RATE_LIMITED) {
        return Effect.gen(function* () {
          yield* bg.writing((ctx) =>
            queueInboundEvent(ctx, {
              event: "email_received",
              outcome: "deferred_rate",
            })
          );
          const retryAfter = Math.max(
            1,
            Math.ceil(((retryAtOf(error) ?? bg.now()) - bg.now()) / 1000)
          );
          return answer(
            503,
            { error: "rate_limited" },
            { "retry-after": String(retryAfter) }
          );
        }).pipe(Effect.orDie);
      }
      return Effect.as(
        Effect.logError("inbound_email_failed", { code: failureCode(error) }),
        answer(500, { error: "failed" })
      );
    })
  );
});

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

const scheduleRetry = (
  bg: BackgroundContext,
  delayMs: number,
  args: FinalizeAttachmentArgs
) =>
  bg.writing((ctx) =>
    insertDispatch(ctx, {
      delayMs: Math.max(0, delayMs),
      key: `${RETRY_KIND}:${args.receiptId}:${args.index}`,
      kind: RETRY_KIND,
      params: args,
    })
  );

const followUp = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs
) {
  const attempt = (args.attempt ?? 0) + 1;
  const retries = (args.retries ?? 0) + 1;
  if (attempt <= MAX_FOLLOW_UPS && retries <= MAX_SCHEDULED_RETRIES) {
    const { claimToken: _held, ...rest } = args;
    yield* scheduleRetry(bg, ATTACHMENT_CLAIM_TTL_MS + 1000, {
      ...rest,
      attempt,
      retries,
    });
  }
  return { status: "in_progress" } as FinalizeOutcome;
});

/**
 * Finalizes one stored attachment as a card, under the receipt's claim. Its
 * failure is what was thrown (`thrownBy`), the claim released first.
 */
export const finalizeAttachment = Effect.fn("email.finalizeAttachment")(
  function* (
    bg: BackgroundContext,
    args: FinalizeAttachmentArgs
  ): Effect.fn.Return<FinalizeOutcome, unknown> {
    const claim = yield* bg.writing((ctx) =>
      claimEmailAttachment(ctx, {
        ...(args.claimToken ? { claimToken: args.claimToken } : {}),
        fileKey: args.fileKey,
        index: args.index,
        receiptKey: args.receiptId,
      })
    );
    if (claim.status === "in_progress") {
      return yield* followUp(bg, args);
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
    return yield* Effect.gen(function* () {
      const { cardId } = yield* finalizeUpload(bg, {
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
      yield* bg.writing((ctx) =>
        queueInboundEvent(ctx, {
          event: "email_attachment_saved",
          kind: format?.kind ?? "other",
          sizeBytes: args.size ?? claim.size,
        })
      );
      return { cardId, status: "saved" } as FinalizeOutcome;
    }).pipe(
      Effect.catchCause(
        (cause): Effect.Effect<FinalizeOutcome, unknown> =>
          failedFinalize(bg, args, claim.claimToken, held, thrownBy(cause))
      )
    );
  }
);

/** What a failed finalize does: follow up, reschedule, drop, or release. */
const failedFinalize = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs,
  claimToken: string,
  held: { claimToken: string; index: number; receiptId: string },
  error: unknown
) {
  const code = errorCode(error);
  if (code === "IN_PROGRESS") {
    return yield* followUp(bg, args);
  }
  if (code === CARD_ERROR_CODES.RATE_LIMITED) {
    const retries = (args.retries ?? 0) + 1;
    if (retries > MAX_SCHEDULED_RETRIES) {
      // Out of retries; a redelivery of the email can still take it over.
      yield* bg.writing((ctx) => releaseEmailAttachment(ctx, held));
      return { status: "in_progress" } as FinalizeOutcome;
    }
    // The card bucket refills within a minute; the object stays pending.
    yield* scheduleRetry(
      bg,
      (retryAtOf(error) ?? bg.now() + 60_000) - bg.now(),
      { ...args, attempt: 0, claimToken, retries }
    );
    return { status: "scheduled" } as FinalizeOutcome;
  }
  const dropReason = dropReasonFor(code);
  if (dropReason) {
    yield* bg.writing((ctx) =>
      dropEmailAttachment(ctx, { ...held, reason: dropReason })
    );
    return {
      status: dropReason === "limit" ? "dropped" : "skipped",
    } as FinalizeOutcome;
  }
  yield* bg.writing((ctx) => releaseEmailAttachment(ctx, held));
  return yield* Effect.fail(error);
});

/** `finalizeAttachment` as the email handler's answer. */
export const finalizeAttachmentAnswer = (
  bg: BackgroundContext,
  args: FinalizeAttachmentArgs
): Effect.Effect<InboundAnswer> =>
  finalizeAttachment(bg, args).pipe(
    Effect.map((outcome) =>
      answer(
        outcome.status === "in_progress" || outcome.status === "scheduled"
          ? 202
          : 200,
        outcome
      )
    ),
    Effect.catchCause((cause) => {
      const error = thrownBy(cause);
      const code = errorCode(error);
      if (code === "NOT_FOUND") {
        return Effect.succeed(answer(404, { error: "unknown_attachment" }));
      }
      return Effect.as(
        Effect.logError("inbound_attachment_failed", {
          code: failureCode(error),
        }),
        answer(500, { error: "failed" })
      );
    })
  );

// `retryEmailAttachment`: a scheduled finalize, as an outbox call the vault
// makes when it is due. A failure gets the same bounded follow-ups; the row
// itself is never retried.
registerDispatchKind(RETRY_KIND, {
  delivery: "call",
  run: (bg: BackgroundContext, row: Pick<DispatchRow, "params">) => {
    const args = row.params as unknown as FinalizeAttachmentArgs;
    return finalizeAttachment(bg, args).pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.logError("inbound_attachment_retry_failed", {
          attempt: args.attempt ?? 0,
          code: failureCode(thrownBy(cause)),
        }).pipe(Effect.andThen(followUp(bg, args)), Effect.asVoid)
      )
    );
  },
});

export const pruneInboundReceipts = (
  ctx: WriteContext
): { deleted: number; hasMore: boolean } => {
  const expired = vaultRows<{ id: string }>(
    ctx.vault.sql<{
      id: string;
    }>`SELECT id FROM inbound_email_receipts WHERE created_at < ${ctx.now - RECEIPT_RETENTION_MS} LIMIT ${PRUNE_BATCH}`
  );
  for (const { id } of expired) {
    ctx.docs.delete(inboundEmailReceipts, id);
  }
  return { deleted: expired.length, hasMore: expired.length === PRUNE_BATCH };
};

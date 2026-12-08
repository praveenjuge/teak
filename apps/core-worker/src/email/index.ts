import {
  inboundEmailDomain,
  isSaveAddress,
} from "@teak/shared/files/inboundEmail";
import PostalMime from "postal-mime";
import { ObjectWriteBlockedError } from "../storage/writeBlocked";
import { type SelectedAttachment, selectAttachments } from "./attachments";
import { verifySender } from "./auth";
import {
  DeliveryError,
  finalizeAttachment,
  ingestEmail,
  type PlannedUpload,
} from "./delivery";
import { buildPayload, maxBodyBytes } from "./payload";
import type {
  BackendInbound,
  Deps,
  InboundEmailEnv,
  InboundMessage,
} from "./types";

// Save by email. Mail to save@<INBOUND_EMAIL_DOMAIN> from a Teak account's
// sign-in address, proven by DMARC, becomes cards: the backend (over the
// in-process `BACKEND_INBOUND`) plans the body card and hands back a key
// for each attachment, which this handler writes to the bucket. Anything that can't be saved is refused while the
// sender's server is still connected; this Worker never sends mail. Logs carry
// outcomes and counts only, never addresses, subjects, bodies or file names.

export const REJECT_UNKNOWN_ADDRESS = "550 5.1.1 Unknown address";
export const REJECT_CANT_SAVE = "550 5.7.1 This address can't save to Teak";
export const REJECT_TOO_BIG = "552 5.3.4 Message too big";
export const REJECT_UNREADABLE = "550 5.6.0 Message could not be read";

/** Email Routing's own limit; anything larger never reaches a Worker. */
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const UPLOAD_RETRY_DELAYS_MS = [500, 1500];
export const UPLOAD_CONCURRENCY = 2;

const AUTO_PRECEDENCE = new Set(["bulk", "junk", "list"]);

export const isAutomated = (message: InboundMessage): boolean => {
  const autoSubmitted = message.headers
    .get("auto-submitted")
    ?.trim()
    .toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") {
    return true;
  }
  const envelopeFrom = message.from.trim();
  if (envelopeFrom === "" || envelopeFrom === "<>") {
    return true;
  }
  const precedence = message.headers.get("precedence")?.trim().toLowerCase();
  return Boolean(
    precedence &&
      AUTO_PRECEDENCE.has(precedence) &&
      message.headers.has("list-id")
  );
};

const putWithRetries = async (
  deps: Deps,
  upload: PlannedUpload,
  attachment: SelectedAttachment
): Promise<"uploaded" | "upload_failed" | "upload_refused"> => {
  for (let attempt = 0; attempt <= UPLOAD_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      await deps.sleep(UPLOAD_RETRY_DELAYS_MS[attempt - 1] ?? 0);
    }
    try {
      await deps.putObject(
        upload.fileKey,
        attachment.content,
        attachment.mimeType
      );
      return "uploaded";
    } catch (error) {
      if (error instanceof ObjectWriteBlockedError) {
        return "upload_refused";
      }
      // Retried below.
    }
  }
  return "upload_failed";
};

const INCOMPLETE_OUTCOME_REGEX =
  /^(?:upload_failed|unreachable|status_(?:5\d\d|408|429))$/u;

export const isIncomplete = (counts: Record<string, number>): boolean =>
  Object.keys(counts).some((outcome) => INCOMPLETE_OUTCOME_REGEX.test(outcome));

/**
 * Stores each attachment the backend asked for (two at a time), then asks the
 * backend to turn it into a card. A part the bucket refuses is skipped and its
 * pending object swept later; one that failed for a passing reason makes the
 * delivery fail once the rest are done, so the sender retries and the backend
 * re-signs only what isn't saved yet.
 */
export const uploadAttachments = async (
  deps: Deps,
  inbound: BackendInbound,
  receiptKey: string,
  uploads: PlannedUpload[],
  attachments: SelectedAttachment[]
): Promise<Record<string, number>> => {
  const byIndex = new Map(attachments.map((part) => [part.index, part]));
  const counts: Record<string, number> = {};
  const count = (outcome: string) => {
    counts[outcome] = (counts[outcome] ?? 0) + 1;
  };
  const queue = [...uploads];
  const runner = async () => {
    for (let upload = queue.shift(); upload; upload = queue.shift()) {
      const attachment = byIndex.get(upload.index);
      if (!attachment) {
        count("unknown_index");
        continue;
      }
      const uploaded = await putWithRetries(deps, upload, attachment);
      if (uploaded !== "uploaded") {
        count(uploaded);
        continue;
      }
      count(
        await finalizeAttachment(deps, inbound, {
          fileKey: upload.fileKey,
          index: upload.index,
          receiptKey,
          size: attachment.size,
        })
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, runner)
  );
  return counts;
};

export const handleEmail = async (
  message: InboundMessage,
  env: InboundEmailEnv,
  deps: Deps
): Promise<void> => {
  const reject = (reason: string, rejection: string) => {
    message.setReject(rejection);
    deps.log({ event: "inbound_email", outcome: "rejected", reason });
  };
  if (
    !isSaveAddress(message.to, inboundEmailDomain(env.INBOUND_EMAIL_DOMAIN))
  ) {
    reject("unknown_address", REJECT_UNKNOWN_ADDRESS);
    return;
  }
  if (isAutomated(message)) {
    deps.log({
      event: "inbound_email",
      outcome: "skipped",
      reason: "automated",
    });
    return;
  }
  if (message.rawSize > MAX_MESSAGE_BYTES) {
    reject("too_big", REJECT_TOO_BIG);
    return;
  }
  const inbound = env.BACKEND_INBOUND;
  if (!inbound) {
    // Thrown, so the sender retries once the Worker is configured.
    throw new Error("email_worker_not_configured");
  }
  let email: Awaited<ReturnType<typeof PostalMime.parse>>;
  try {
    email = await PostalMime.parse(message.raw);
  } catch {
    reject("unreadable", REJECT_UNREADABLE);
    return;
  }
  const verdict = verifySender(email);
  if (!verdict.ok) {
    reject(verdict.reason, REJECT_CANT_SAVE);
    return;
  }
  const attachments = selectAttachments(email);
  const result = await ingestEmail(
    deps,
    inbound,
    buildPayload(
      email,
      verdict.from,
      attachments,
      maxBodyBytes(env.MAX_BODY_BYTES)
    )
  );
  if (result.kind === "unknown_sender") {
    reject("unknown_sender", REJECT_CANT_SAVE);
    return;
  }
  deps.log({
    attachments: attachments.length,
    event: "inbound_email",
    outcome: result.status,
    uploads: result.uploads.length,
  });
  if (!result.receiptKey || result.uploads.length === 0) {
    return;
  }
  const counts = await uploadAttachments(
    deps,
    inbound,
    result.receiptKey,
    result.uploads,
    attachments
  );
  deps.log({ event: "inbound_email_attachments", ...counts });
  if (isIncomplete(counts)) {
    throw new DeliveryError("attachments_incomplete");
  }
};

export const emailDeps = (putObject: Deps["putObject"]): Deps => ({
  log: (entry) => console.log(JSON.stringify(entry)),
  putObject,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

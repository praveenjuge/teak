import {
  type InboundEmail,
  isRecord,
  parseInboundEmail,
} from "@teak/convex/shared/inboundEmail";
import {
  INBOUND_EMAIL_MAX_REQUEST_BYTES,
  isVaultName,
} from "@teak/files-protocol";
import { drizzle } from "drizzle-orm/d1";
import {
  type BackgroundContext,
  servesBackgroundWork,
} from "../background/context";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { vaultFor } from "../vault/userVault";
import { servesAnyWrites, servesWritesFor } from "../writeAccess";
import {
  type FinalizeAttachmentArgs,
  finalizeAttachmentAnswer,
  findSender,
  type InboundAnswer,
  ingestEmail,
  parseReceiptKey,
} from "./ingest";

// Save by email's way into teak-api: what the Core Worker's email handler
// (apps/core-worker/src/email) posts to Convex's `/inbound/email` and
// `/inbound/email/attachments`, taken over the `TEAK_API_INBOUND` service
// binding (the `InboundEmail` entrypoint, src/index.ts) instead of signed
// HTTP, and answered with the status and body Convex's routes give, so the
// handler reads them the same way. The email is checked here, its sender
// found in D1, and the rest runs in the sender's vault. Where teak-api takes
// no writes (`TEAK_API_SERVES_WRITES`), every call answers 501 and nothing
// is saved; the handler then retries, as it does for any 5xx.

const MAX_ATTACHMENT_REQUEST_BYTES = 8 * 1024;
/** A user ID, a colon and a receipt ID: longer than Convex's 64. */
const MAX_RECEIPT_KEY_LENGTH = 256;

export type InboundCall =
  | { email: InboundEmail; kind: "email"; teakUserId: string }
  | { args: FinalizeAttachmentArgs; kind: "attachment"; teakUserId: string };

const json = (status: number, body: unknown): InboundAnswer => ({
  status,
  body,
});

const NOT_SERVED = json(501, { error: "not_served" });

// Only for an account teak-api takes writes for (src/writeAccess.ts): the
// sender's, once it is found.
const writesOn = (env: Env) => servesAnyWrites(env);

const byteLength = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value ?? null)).byteLength;

/** `POST /inbound/email`: one verified email the Core Worker read. */
export const serveInboundEmail = async (
  env: Env,
  payload: unknown
): Promise<InboundAnswer> => {
  if (!(await writesOn(env))) {
    return NOT_SERVED;
  }
  if (byteLength(payload) > INBOUND_EMAIL_MAX_REQUEST_BYTES) {
    return json(413, { error: "too_large" });
  }
  const email = parseInboundEmail(payload);
  if (!email) {
    return json(400, { error: "invalid_payload" });
  }
  const teakUserId = await findSender(
    drizzle(env.GLOBAL_DB, { schema: globalSchema }),
    email.from
  );
  if (!teakUserId) {
    return json(404, { error: "unknown_sender" });
  }
  if (!(await servesWritesFor(env, teakUserId))) {
    return NOT_SERVED;
  }
  return await vaultFor(env, teakUserId).serveInbound({
    email,
    kind: "email",
    teakUserId,
  });
};

/** `POST /inbound/email/attachments`: one attachment the Core Worker stored. */
export const serveInboundAttachment = async (
  env: Env,
  body: unknown
): Promise<InboundAnswer> => {
  if (!(await writesOn(env))) {
    return NOT_SERVED;
  }
  if (byteLength(body) > MAX_ATTACHMENT_REQUEST_BYTES) {
    return json(413, { error: "too_large" });
  }
  if (
    !(
      isRecord(body) &&
      body.v === 1 &&
      typeof body.receiptKey === "string" &&
      body.receiptKey.length <= MAX_RECEIPT_KEY_LENGTH &&
      Number.isSafeInteger(body.index) &&
      typeof body.fileKey === "string" &&
      body.fileKey.length <= 1024 &&
      (body.size === undefined || Number.isSafeInteger(body.size))
    )
  ) {
    return json(400, { error: "invalid_payload" });
  }
  const receipt = parseReceiptKey(body.receiptKey);
  if (!(receipt && isVaultName(receipt.teakUserId))) {
    return json(404, { error: "unknown_attachment" });
  }
  if (!(await servesWritesFor(env, receipt.teakUserId))) {
    return NOT_SERVED;
  }
  return await vaultFor(env, receipt.teakUserId).serveInbound({
    args: {
      fileKey: body.fileKey,
      index: body.index as number,
      receiptId: receipt.receiptId,
      ...(typeof body.size === "number" ? { size: body.size } : {}),
    },
    kind: "attachment",
    teakUserId: receipt.teakUserId,
  });
};

/** The vault's half of a call (`UserVault.serveInbound`). */
export const serveInboundInVault = async (
  bg: BackgroundContext,
  call: InboundCall
): Promise<InboundAnswer> => {
  if (!servesBackgroundWork(bg.env, bg.stores.vault)) {
    return NOT_SERVED;
  }
  return call.kind === "email"
    ? await ingestEmail(bg, call.email)
    : await finalizeAttachmentAnswer(bg, call.args);
};

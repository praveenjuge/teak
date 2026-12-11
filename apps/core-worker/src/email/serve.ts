import {
  INBOUND_EMAIL_MAX_REQUEST_BYTES,
  type InboundEmail,
  isRecord,
  parseInboundEmail,
} from "@teak/shared/inboundEmail";
import type { BackgroundContext } from "../backend/background/context";
import type { Env } from "../backend/env";
import { isVaultName } from "../protocol";
import { callVault, queryGlobal } from "../services";
import {
  type FinalizeAttachmentArgs,
  finalizeAttachmentAnswer,
  findSender,
  type InboundAnswer,
  ingestEmail,
  parseReceiptKey,
} from "./ingest";

// Save by email's way into the backend: the Core Worker's email handler
// (apps/core-worker/src/email) hands over an email or a stored attachment
// through the `BACKEND_INBOUND` service binding (the `InboundEmail`
// entrypoint, src/index.ts) and gets an HTTP status and body back. The email
// is checked here, its sender found in D1, and the rest runs in the sender's
// vault.

const MAX_ATTACHMENT_REQUEST_BYTES = 8 * 1024;
/** A user ID, a colon and a receipt ID. */
const MAX_RECEIPT_KEY_LENGTH = 256;

export type InboundCall =
  | { email: InboundEmail; kind: "email"; teakUserId: string }
  | { args: FinalizeAttachmentArgs; kind: "attachment"; teakUserId: string };

const json = (status: number, body: unknown): InboundAnswer => ({
  status,
  body,
});

const byteLength = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value ?? null)).byteLength;

/** `POST /inbound/email`: one verified email the Core Worker read. */
export const serveInboundEmail = async (
  env: Env,
  payload: unknown
): Promise<InboundAnswer> => {
  if (byteLength(payload) > INBOUND_EMAIL_MAX_REQUEST_BYTES) {
    return json(413, { error: "too_large" });
  }
  const email = parseInboundEmail(payload);
  if (!email) {
    return json(400, { error: "invalid_payload" });
  }
  const teakUserId = await queryGlobal(env, (db) => findSender(db, email.from));
  if (!teakUserId) {
    return json(404, { error: "unknown_sender" });
  }
  return await callVault(env, teakUserId, (vault) =>
    vault.serveInbound({ email, kind: "email", teakUserId })
  );
};

/** `POST /inbound/email/attachments`: one attachment the Core Worker stored. */
export const serveInboundAttachment = async (
  env: Env,
  body: unknown
): Promise<InboundAnswer> => {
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
  const { fileKey, index, size } = body;
  return await callVault(env, receipt.teakUserId, (vault) =>
    vault.serveInbound({
      args: {
        fileKey,
        index: index as number,
        receiptId: receipt.receiptId,
        ...(typeof size === "number" ? { size } : {}),
      },
      kind: "attachment",
      teakUserId: receipt.teakUserId,
    })
  );
};

/** The vault's half of a call (`UserVault.serveInbound`). */
export const serveInboundInVault = async (
  bg: BackgroundContext,
  call: InboundCall
): Promise<InboundAnswer> =>
  call.kind === "email"
    ? await ingestEmail(bg, call.email)
    : await finalizeAttachmentAnswer(bg, call.args);

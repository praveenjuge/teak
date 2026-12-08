import { MAX_FILE_NAME_LENGTH } from "./fileFormats";
import { sha256Hex } from "./files/hash";

/**
 * The Save by email address, which the backend shows and the Core Worker
 * accepts mail for: `save@<domain>`, and `save+anything@<domain>`. Both
 * sides read the domain from their own INBOUND_EMAIL_DOMAIN through
 * `inboundEmailDomain`, so they normalise it the same way.
 */

/**
 * The domain a deployment without INBOUND_EMAIL_DOMAIN uses: Teak's own.
 * A self-hosted deployment that turns Save by email on sets its own on both
 * sides (self-hosting.mdx).
 */
export const DEFAULT_INBOUND_EMAIL_DOMAIN = "in.teakvault.com";

/** A deployment's Save by email domain, lowercase. */
export const inboundEmailDomain = (configured: string | undefined): string =>
  configured?.trim().toLowerCase() || DEFAULT_INBOUND_EMAIL_DOMAIN;

/** The address people send to. */
export const inboundSaveAddress = (domain: string): string => `save@${domain}`;

const SAVE_ADDRESS_REGEX = /^save(?:\+[^@]*)?@([^@]+)$/i;

/** Mail to this recipient is for Save by email on `domain`. */
export const isSaveAddress = (to: string, domain: string): boolean => {
  const address = to.trim().replace(/^<|>$/g, "");
  const match = SAVE_ADDRESS_REGEX.exec(address);
  return match?.[1]?.toLowerCase() === domain.trim().toLowerCase();
};

/** Header fields (subject, date, Message-ID) are cut to RFC 5322's line limit. */
export const INBOUND_EMAIL_FIELD_MAX_CHARS = 998;

/** The most bytes the backend reads of one email request; it answers 413 above. */
export const INBOUND_EMAIL_MAX_REQUEST_BYTES = 3 * 1024 * 1024;

/**
 * Room in a request for everything besides the two bodies: the header fields
 * and up to 50 attachments' names, types and sizes.
 */
const INBOUND_EMAIL_ENVELOPE_BYTES = 256 * 1024;

/** The text and HTML bodies each stay under this, as encoded in the request. */
export const INBOUND_EMAIL_MAX_BODY_BYTES =
  (INBOUND_EMAIL_MAX_REQUEST_BYTES - INBOUND_EMAIL_ENVELOPE_BYTES) / 2;

/** A message the Core Worker hands the backend's `InboundEmail.ingest`. */
export interface InboundEmailPayload {
  attachments: Array<{
    fileName: string;
    index: number;
    mimeType: string;
    size: number;
  }>;
  date: string | null;
  from: string;
  html: string | null;
  messageId: string | null;
  subject: string;
  text: string | null;
  v: 1;
}

const HIGH_SURROGATE_END_REGEX = /[\uD800-\uDBFF]$/u;

/** At most `max` UTF-16 units, never ending inside a surrogate pair. */
export const cutUtf16 = (value: string, max: number): string => {
  if (value.length <= max) {
    return value;
  }
  const cut = value.slice(0, max);
  return HIGH_SURROGATE_END_REGEX.test(cut) ? cut.slice(0, -1) : cut;
};

// Save by email: the message the Core Worker posts (apps/core-worker,
// src/email/payload.ts), as the backend (`apps/core-worker/src/email/serve.ts`) reads it.

const SUBJECT_FIELD = "subject";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Up to two suffixes, so a compound format like `.tokens.json` survives.
const FILE_EXTENSION_REGEX = /(?:\.[^.\s]{1,16}){1,2}$/u;

const cutFileName = (fileName: string): string => {
  const name = fileName.trim();
  if (name.length <= MAX_FILE_NAME_LENGTH) {
    return name;
  }
  const extension = FILE_EXTENSION_REGEX.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - extension.length);
  return cutUtf16(stem, MAX_FILE_NAME_LENGTH - extension.length) + extension;
};

const optionalText = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 ? cutUtf16(value, max) : null;

export interface InboundEmail {
  attachments: {
    fileName: string;
    index: number;
    mimeType: string;
    size: number;
  }[];
  date: string | null;
  from: string;
  html: string | null;
  messageId: string | null;
  subjectLine: string;
  text: string | null;
}

export const parseInboundEmail = (value: unknown): InboundEmail | null => {
  if (!(isRecord(value) && value.v === 1 && typeof value.from === "string")) {
    return null;
  }
  const from = value.from.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(from) || from.length > 320) {
    return null;
  }
  const attachments = Array.isArray(value.attachments)
    ? value.attachments.flatMap((item) =>
        isRecord(item) &&
        Number.isSafeInteger(item.index) &&
        typeof item.fileName === "string" &&
        typeof item.mimeType === "string" &&
        Number.isSafeInteger(item.size) &&
        (item.size as number) >= 0
          ? [
              {
                fileName: cutFileName(item.fileName),
                index: item.index as number,
                mimeType: cutUtf16(item.mimeType, 255),
                size: item.size as number,
              },
            ]
          : []
      )
    : [];
  return {
    attachments,
    date: optionalText(value.date, INBOUND_EMAIL_FIELD_MAX_CHARS),
    from,
    html: optionalText(value.html, INBOUND_EMAIL_MAX_REQUEST_BYTES),
    messageId: optionalText(value.messageId, INBOUND_EMAIL_FIELD_MAX_CHARS),
    // Read by name: `.subject` is reserved for auth identities by lint.
    subjectLine:
      optionalText(value[SUBJECT_FIELD], INBOUND_EMAIL_FIELD_MAX_CHARS) ?? "",
    text: optionalText(value.text, INBOUND_EMAIL_MAX_REQUEST_BYTES),
  };
};

/**
 * One key per delivered email, so a redelivery is recognized: its Message-ID,
 * or, without one, its sender, Date, subject and body. A later resend of the
 * same thing has a new Date and is saved again.
 */
export const inboundMessageKey = async (userId: string, email: InboundEmail) =>
  await sha256Hex(
    email.messageId
      ? `${userId}\nmessage-id\n${email.messageId}`
      : [
          userId,
          "fallback",
          email.from,
          email.date ?? "",
          email.subjectLine,
          await sha256Hex(`${email.text ?? ""}\n${email.html ?? ""}`),
        ].join("\n")
  );

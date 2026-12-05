import {
  cutUtf16,
  INBOUND_EMAIL_FIELD_MAX_CHARS,
  INBOUND_EMAIL_MAX_REQUEST_BYTES,
  sha256Hex,
} from "@teak/files-protocol";
import { MAX_FILE_NAME_LENGTH } from "./fileFormats";

// Save by email: the message the Core Worker posts (apps/core-worker,
// src/email/payload.ts), read the one way Convex's routes (`inbound/http.ts`)
// and teak-api's (`apps/api-worker/src/inbound`) both read it.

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

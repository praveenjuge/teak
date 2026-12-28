import { MAX_FILE_NAME_LENGTH } from "@teak/shared/files/fileFormats";

export const DEFAULT_INBOUND_EMAIL_DOMAIN = "in.teakvault.com";

export const inboundEmailDomain = (configured: string | undefined): string =>
  configured?.trim().toLowerCase() || DEFAULT_INBOUND_EMAIL_DOMAIN;

export const inboundSaveAddress = (domain: string): string => `save@${domain}`;

const SAVE_ADDRESS_REGEX = /^save(?:\+[^@]*)?@([^@]+)$/i;

export const isSaveAddress = (to: string, domain: string): boolean => {
  const address = to.trim().replace(/^<|>$/g, "");
  const match = SAVE_ADDRESS_REGEX.exec(address);
  return match?.[1]?.toLowerCase() === domain.trim().toLowerCase();
};

/** Header fields (subject, date, Message-ID) are cut to RFC 5322's line limit. */
export const INBOUND_EMAIL_FIELD_MAX_CHARS = 998;

/** The most bytes the backend reads of one email request; it answers 413 above. */
export const INBOUND_EMAIL_MAX_REQUEST_BYTES = 3 * 1024 * 1024;

const INBOUND_EMAIL_ENVELOPE_BYTES = 256 * 1024;

export const INBOUND_EMAIL_MAX_BODY_BYTES =
  (INBOUND_EMAIL_MAX_REQUEST_BYTES - INBOUND_EMAIL_ENVELOPE_BYTES) / 2;

export interface InboundEmailPayload {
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

const SUBJECT_FIELD = "subject";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
    subjectLine:
      optionalText(value[SUBJECT_FIELD], INBOUND_EMAIL_FIELD_MAX_CHARS) ?? "",
    text: optionalText(value.text, INBOUND_EMAIL_MAX_REQUEST_BYTES),
  };
};

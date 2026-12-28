import type { FilesImageRendition } from "@teak/shared/files/images";
import type { FilesAiGenerationFacts } from "./metadata";

export const FILES_PROTOCOL_VERSION = 1 as const;
export const FILES_PROCESSOR_VERSION = "2026-08-26.1" as const;
export const FILES_UPLOAD_PATH = "/__upload/v1" as const;

export const FILES_UPLOAD_MAX_TTL_SECONDS = 15 * 60;

/** What the `capabilities` op reports. */
export interface FilesCapabilities {
  ai: boolean;
  browser: boolean;
  crons: string[];
  dispatchItems: readonly string[];
  fetcher: boolean;
  images: boolean;
  importModes: readonly string[];
  onboardingFiles: boolean;
  renderer: boolean;
  rendererHealthy?: boolean;
  vectors: boolean;
  vectorTypes: boolean;
  workflows: boolean;
}

/** A Worker that doesn't know a mode answers INVALID_INPUT. */
export const FILES_INSPECT_MODES = [
  "css",
  "office",
  "pdf",
  "text",
  "zip",
] as const;
export type FilesInspectMode = (typeof FILES_INSPECT_MODES)[number];

export const isFilesInspectMode = (value: unknown): value is FilesInspectMode =>
  typeof value === "string" &&
  (FILES_INSPECT_MODES as readonly string[]).includes(value);

export type FilesErrorCode =
  | "AI_CAPACITY"
  | "AI_INVALID_OUTPUT"
  | "AUTH_EXPIRED"
  | "AUTH_INVALID"
  | "CONFLICT"
  | "INTERNAL"
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMITED"
  | "RENDERER_UNAVAILABLE"
  | "UNSUPPORTED";

export interface FilesErrorEnvelope {
  error: {
    code: FilesErrorCode;
    aiFacts?: FilesAiGenerationFacts;
    message: string;
    requestId: string;
    retryable: boolean;
  };
  ok: false;
  version: typeof FILES_PROTOCOL_VERSION;
}

export interface FilesSuccessEnvelope<T> {
  data: T;
  ok: true;
  requestId: string;
  version: typeof FILES_PROTOCOL_VERSION;
}

export type FilesEnvelope<T> = FilesErrorEnvelope | FilesSuccessEnvelope<T>;

export interface FilesFinalizeImageResult {
  content?: undefined;
  decodedFormat: string;
  destinationKey: string;
  height: number | null;
  sourceEtag: string;
  storedEtag: string;
  storedFileSize: number;
  storedMimeType?: string;
  width: number | null;
}

export interface FilesFinalizeImageParams {
  destinationKey: string;
  expectedEtag?: string;
  expectedSize?: number;
  sourceKey: string;
}

export const buildMultipartPartSigningPayload = ({
  expiresAt,
  key,
  partNumber,
  uploadId,
  size = null,
}: {
  size?: number | null;
  expiresAt: string;
  key: string;
  partNumber: number;
  uploadId: string;
}): string =>
  [
    "multipart-part",
    String(FILES_PROTOCOL_VERSION),
    key,
    uploadId,
    String(partNumber),
    expiresAt,
    ...(size === null ? [] : [String(size)]),
  ].join("\n");

export const buildImageSigningPayload = ({
  expiresAt,
  key,
  rendition,
}: {
  expiresAt: string;
  key: string;
  rendition: FilesImageRendition;
}): string =>
  ["image", String(FILES_PROTOCOL_VERSION), rendition, key, expiresAt].join(
    "\n"
  );

/**
 * Signing payload for single-file PUT uploads. Binds the HTTP method, object
 * key, expiry, content type, and expected size into one HMAC. Size is bound
 * only when known ahead of time; server-generated media (screenshots,
 * thumbnails) signs with an empty size and relies on the worker's hard cap.
 * An empty contentType (no `ct` param) leaves the content type unbound: the
 * worker stores the request's validated Content-Type but the signature does
 * not cover it — used when the encoding is decided at generation time
 * (e.g. WebP-vs-JPEG video frames).
 * `cardFor` names the account whose vault makes the file's card once it is
 * in; without one the payload is as it always was.
 */
export const buildUploadSigningPayload = ({
  cardFor,
  contentType,
  expiresAt,
  key,
  method = "PUT",
  size = null,
}: {
  cardFor?: string;
  contentType: string;
  expiresAt: string;
  key: string;
  method?: string;
  size?: number | null;
}): string =>
  [
    "upload",
    String(FILES_PROTOCOL_VERSION),
    method,
    key,
    contentType,
    size === null ? "" : String(size),
    expiresAt,
    ...(cardFor === undefined ? [] : [`card:${cardFor}`]),
  ].join("\n");

export const buildImageSourceSigningPayload = ({
  expiresAt,
  key,
}: {
  expiresAt: string;
  key: string;
}): string =>
  ["image-source", String(FILES_PROTOCOL_VERSION), key, expiresAt].join("\n");

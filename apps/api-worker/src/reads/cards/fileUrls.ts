import { inferFileFormat } from "@teak/convex/shared/fileFormats";
import {
  buildFileSigningPayload,
  buildImageSigningPayload,
  FILES_IMAGE_PATH,
  FILES_SIGNED_URL_MIN_VALIDITY_SECONDS,
  type FilesImageRendition,
  filesExportKeyRoot,
  filesUserKeyRoot,
  hmacSha256Hex,
  parseFilesKeyPrefix,
} from "@teak/files-protocol";
import type { ReadEnv } from "../context";

// Signed file links, as `storage/fileUrls.ts` signs them on Convex: the
// same payloads, secret and 6-hour expiry buckets, so a link teak-api signs
// is the link Convex signs for the same file in the same window.

const SIGNED_URL_BUCKET_SECONDS = 6 * 60 * 60;

export const bucketedSignatureExpiry = (
  nowSeconds = Math.floor(Date.now() / 1000)
): number =>
  (Math.floor(nowSeconds / SIGNED_URL_BUCKET_SECONDS) + 1) *
    SIGNED_URL_BUCKET_SECONDS +
  FILES_SIGNED_URL_MIN_VALIDITY_SECONDS;

const isInNamespace = (env: ReadEnv, key: string): boolean => {
  const prefix = parseFilesKeyPrefix(env.R2_KEY_PREFIX);
  return (
    key.startsWith(filesUserKeyRoot(prefix)) ||
    key.startsWith(filesExportKeyRoot(prefix))
  );
};

interface DownloadResponsePolicy {
  contentDisposition?: "attachment" | "inline" | `attachment; ${string}`;
  contentType?: string;
}

/** `attachment` with the file's name (RFC 6266 / RFC 8187). */
export const attachmentContentDisposition = (
  fileName: string
): `attachment; ${string}` => {
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename*=UTF-8''${encoded}`;
};

export const fileDownloadResponsePolicy = (
  fileName: string | null
): Required<DownloadResponsePolicy> => {
  const format = fileName ? inferFileFormat({ fileName }) : null;
  if (!format) {
    return {
      contentDisposition: "attachment",
      contentType: "application/octet-stream",
    };
  }
  const canRenderInline =
    format.id !== "svg" &&
    (format.id === "pdf" ||
      ["audio", "image", "video"].includes(format.cardType));
  return {
    contentDisposition: canRenderInline ? "inline" : "attachment",
    contentType: format.mimeType,
  };
};

const signingConfig = (env: ReadEnv) => {
  const base = env.FILES_BASE;
  const secret = env.FILES_SIGNING_SECRET;
  if (!(base && secret)) {
    throw new Error("files_worker_not_configured");
  }
  return { base: base.replace(/\/+$/, ""), secret };
};

const signObjectUrl = async (
  env: ReadEnv,
  key: string,
  response: DownloadResponsePolicy
) => {
  const { base, secret } = signingConfig(env);
  const exp = String(bucketedSignatureExpiry());
  const signature = await hmacSha256Hex(
    secret,
    buildFileSigningPayload({ key, exp, ...response })
  );
  const params = new URLSearchParams({ exp, sig: signature });
  if (response.contentType) {
    params.set("ct", response.contentType);
  }
  if (response.contentDisposition) {
    params.set("cd", response.contentDisposition);
  }
  return `${base}/${key}?${params.toString()}`;
};

/**
 * A signed link to a stored object, or null for no key or a key outside
 * this deployment's namespace (`tryResolveObjectUrl`). With a file name,
 * the link carries the type and disposition the file opens with.
 */
export const tryResolveObjectUrl = async (
  env: ReadEnv,
  key?: string,
  fileName?: string | null
): Promise<string | null> => {
  if (!(key && isInNamespace(env, key))) {
    return null;
  }
  return await signObjectUrl(
    env,
    key,
    fileName === undefined ? {} : fileDownloadResponsePolicy(fileName)
  );
};

/** A signed download link that saves under the file's name. */
export const resolveDownloadUrl = async (
  env: ReadEnv,
  key: string,
  fileName: string
): Promise<string | null> => {
  if (!isInNamespace(env, key)) {
    return null;
  }
  return await signObjectUrl(env, key, {
    contentType: fileDownloadResponsePolicy(fileName).contentType,
    contentDisposition: attachmentContentDisposition(fileName),
  });
};

/** A signed link to an image rendition (`tryResolveImageUrl`). */
export const tryResolveImageUrl = async (
  env: ReadEnv,
  key: string | undefined,
  rendition: FilesImageRendition
): Promise<string | null> => {
  if (!(key && isInNamespace(env, key))) {
    return null;
  }
  const { base, secret } = signingConfig(env);
  const expiresAt = String(bucketedSignatureExpiry());
  const signature = await hmacSha256Hex(
    secret,
    buildImageSigningPayload({ expiresAt, key, rendition })
  );
  const params = new URLSearchParams({ exp: expiresAt, sig: signature });
  return `${base}${FILES_IMAGE_PATH}/${rendition}/${encodeURIComponent(key)}?${params.toString()}`;
};

import { inferFileFormat } from "@teak/shared/fileFormats";
import {
  FILES_IMAGE_PATH,
  type FilesImageRendition,
} from "@teak/shared/files/images";
import {
  buildFileSigningPayload,
  FILES_SIGNED_URL_MIN_VALIDITY_SECONDS,
  filesExportKeyRoot,
  filesUserKeyRoot,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Data, Effect } from "effect";
import { buildImageSigningPayload, hmacSha256Hex } from "../../protocol";
import { readSecret, readText, settings } from "../../services/config";
import type { ReadEnv } from "../reads/context";

// Signed file links, in 6-hour expiry buckets, so the same file signed in
// the same window gets the same link.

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

/** Links can't be signed: the files Worker's base or secret is missing. */
export class FilesNotConfigured extends Data.TaggedError("FilesNotConfigured")<{
  message: string;
}> {}

const signingConfig = (
  env: ReadEnv
): Effect.Effect<{ base: string; secret: string }, FilesNotConfigured> => {
  const base = readText(env, settings.filesBase);
  const secret = readSecret(env, settings.filesSigningSecret);
  return base && secret
    ? Effect.succeed({ base: base.replace(/\/+$/, ""), secret })
    : Effect.fail(
        new FilesNotConfigured({ message: "files_worker_not_configured" })
      );
};

const hmac = (secret: string, payload: string) =>
  Effect.promise(() => hmacSha256Hex(secret, payload));

const signObjectUrl = Effect.fnUntraced(function* (
  env: ReadEnv,
  key: string,
  response: DownloadResponsePolicy
) {
  const { base, secret } = yield* signingConfig(env);
  const exp = String(bucketedSignatureExpiry());
  const signature = yield* hmac(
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
});

/**
 * A signed link to a stored object, or null for no key or a key outside
 * this deployment's namespace. With a file name, the link carries the type
 * and disposition the file opens with.
 */
export const objectUrl = (
  env: ReadEnv,
  key?: string,
  fileName?: string | null
): Effect.Effect<string | null, FilesNotConfigured> =>
  key && isInNamespace(env, key)
    ? signObjectUrl(
        env,
        key,
        fileName === undefined ? {} : fileDownloadResponsePolicy(fileName)
      )
    : Effect.succeed(null);

/** A signed download link that saves under the file's name. */
export const downloadUrl = (
  env: ReadEnv,
  key: string,
  fileName: string
): Effect.Effect<string | null, FilesNotConfigured> =>
  isInNamespace(env, key)
    ? signObjectUrl(env, key, {
        contentType: fileDownloadResponsePolicy(fileName).contentType,
        contentDisposition: attachmentContentDisposition(fileName),
      })
    : Effect.succeed(null);

const signImageUrl = Effect.fnUntraced(function* (
  env: ReadEnv,
  key: string,
  rendition: FilesImageRendition
) {
  const { base, secret } = yield* signingConfig(env);
  const expiresAt = String(bucketedSignatureExpiry());
  const signature = yield* hmac(
    secret,
    buildImageSigningPayload({ expiresAt, key, rendition })
  );
  const params = new URLSearchParams({ exp: expiresAt, sig: signature });
  return `${base}${FILES_IMAGE_PATH}/${rendition}/${encodeURIComponent(key)}?${params.toString()}`;
});

/** A signed link to an image rendition, or null as `objectUrl`. */
export const imageUrl = (
  env: ReadEnv,
  key: string | undefined,
  rendition: FilesImageRendition
): Effect.Effect<string | null, FilesNotConfigured> =>
  key && isInNamespace(env, key)
    ? signImageUrl(env, key, rendition)
    : Effect.succeed(null);

/** `objectUrl` as a Promise (`tryResolveObjectUrl`). */
export const tryResolveObjectUrl = (
  ...args: Parameters<typeof objectUrl>
): Promise<string | null> => Effect.runPromise(objectUrl(...args));

/** `downloadUrl` as a Promise. */
export const resolveDownloadUrl = (
  ...args: Parameters<typeof downloadUrl>
): Promise<string | null> => Effect.runPromise(downloadUrl(...args));

/** `imageUrl` as a Promise (`tryResolveImageUrl`). */
export const tryResolveImageUrl = (
  ...args: Parameters<typeof imageUrl>
): Promise<string | null> => Effect.runPromise(imageUrl(...args));

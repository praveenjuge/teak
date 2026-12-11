import { readResponseBlobWithinLimit } from "@teak/shared/boundedResponse";
import { MAX_FILE_SIZE } from "@teak/shared/fileFormats";
import { assertUrlStructureSafe } from "@teak/shared/files/ssrf";
import { Cause, Data, Effect, identity, Option } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type { UploadedFile } from "teak-sdk";
import type { TeakSaveResponse } from "../types/messages";
import { browserCall } from "./browserCall";
import { teakEffectClient } from "./oauthAuth";
import {
  type SaveSource,
  type SaveToTeakDependencies,
  savedResult,
  saveFailure,
} from "./saveToTeak";

const CONTENT_DISPOSITION_FILENAME_REGEX =
  /filename\*?=(?:UTF-8''|")?([^";]+)/iu;

export type { UploadedFile } from "teak-sdk";
export interface FileUploadDependencies extends SaveToTeakDependencies {
  onUploaded?: (uploaded: UploadedFile) => Effect.Effect<void>;
}

export interface DownloadDependencies {
  /** Downloads a file to save; the browser's fetch by default. */
  fetchImpl?: typeof fetch;
}
export interface FileUploadInput {
  bytes: Blob;
  fileName: string;
  idempotencyKey?: string;
  mimeType?: string;
  source: Extract<SaveSource, "context-menu-asset" | "popup-file">;
  uploaded?: UploadedFile;
}

export const ASSET_REDIRECTED = "ASSET_REDIRECTED";
export const ASSET_IS_PAGE = "ASSET_IS_PAGE";
/** The site refused or broke off the download of a file. */
export const ASSET_DOWNLOAD_FAILED = "ASSET_DOWNLOAD_FAILED";

export const WEB_PAGE_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\b/iu;

const errorResponse = (message: string, code?: string): TeakSaveResponse => ({
  code,
  message,
  status: "error",
});

const fileTooLargeResponse = (): TeakSaveResponse =>
  errorResponse(
    `File must be between 1 byte and ${MAX_FILE_SIZE} bytes`,
    "FILE_TOO_LARGE"
  );

const safeUrlStructure = Option.liftThrowable(assertUrlStructureSafe);

export const isSafeDownloadableAssetUrl = (value: string): boolean => {
  const url = safeUrlStructure(value);
  if (Option.isNone(url)) {
    return false;
  }
  const hostname = url.value.hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  return !(
    hostname === "localhost" ||
    hostname === "local" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  );
};

const decodeComponent = Option.liftThrowable(decodeURIComponent);
/** The name with its %-escapes read, or as it is when they are broken. */
const decodedOr = (name: string) =>
  Option.getOrElse(decodeComponent(name), () => name);

const fileNameFromResponse = (response: Response, assetUrl: string): string => {
  const disposition = response.headers.get("content-disposition") ?? "";
  const dispositionName =
    CONTENT_DISPOSITION_FILENAME_REGEX.exec(disposition)?.[1];
  if (dispositionName) {
    return decodedOr(dispositionName.trim());
  }

  const pathName = new URL(assetUrl).pathname.split("/").filter(Boolean).pop();
  if (pathName) {
    return decodedOr(pathName);
  }
  return "download";
};

/** Uploads a file and saves it as a card; a failure becomes the result. */
export const saveFileToTeak = (
  input: FileUploadInput,
  dependencies: FileUploadDependencies = {}
): Effect.Effect<TeakSaveResponse> =>
  Effect.gen(function* () {
    const client = dependencies.client ?? teakEffectClient();
    const onUploaded = dependencies.onUploaded;
    const idempotencyKey = input.idempotencyKey ?? crypto.randomUUID();
    return savedResult(
      yield* client.cards.createFromFile(
        {
          bytes: input.bytes,
          content: input.fileName.trim(),
          fileName: input.fileName,
          mimeType: input.mimeType || undefined,
          ...(onUploaded ? { onUploaded } : {}),
          uploaded: input.uploaded,
        },
        { idempotencyKey }
      )
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.succeed(saveFailure(Cause.squash(cause), "Upload failed"))
    ),
    Effect.withSpan("saveFileToTeak")
  );

/** The site's answer was not a file the extension can save. */
class AssetRefused extends Data.TaggedError("AssetRefused")<{
  readonly result: TeakSaveResponse;
}> {}

const refuse = (result: TeakSaveResponse) => new AssetRefused({ result });

/**
 * Downloads a file a page shows (an image, a video, a linked file) to save
 * it, without cookies and without following a redirect.
 */
export const downloadAssetFile = (
  assetUrl: string,
  dependencies: DownloadDependencies = {}
): Effect.Effect<FileUploadInput | TeakSaveResponse> => {
  if (!isSafeDownloadableAssetUrl(assetUrl)) {
    return Effect.succeed(
      errorResponse(
        "This asset URL cannot be downloaded safely.",
        "UNSAFE_ASSET_URL"
      )
    );
  }
  const download = Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    // A redirect is never followed; it gets its own code so a plain link
    // that redirects can be saved as a link instead.
    const answer = yield* client.get(assetUrl);
    const response = yield* Option.match(HttpClientResponse.toWeb(answer), {
      onNone: () =>
        Effect.fail(
          refuse(
            errorResponse(
              "The asset could not be downloaded.",
              ASSET_DOWNLOAD_FAILED
            )
          )
        ),
      onSome: Effect.succeed,
    });
    const drop = response.body
      ? browserCall("body.cancel", () => response.body?.cancel()).pipe(
          Effect.ignore
        )
      : Effect.void;
    if (
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400)
    ) {
      yield* drop;
      return yield* refuse(
        errorResponse(
          "The asset could not be downloaded safely.",
          ASSET_REDIRECTED
        )
      );
    }
    // A page that refuses an anonymous fetch (a login wall, a bot check)
    // answers with HTML, which says the link is a page, not a file.
    if (
      !response.ok &&
      WEB_PAGE_TYPE.test(response.headers.get("content-type") ?? "")
    ) {
      yield* drop;
      return yield* refuse(
        errorResponse(
          "The asset could not be downloaded safely.",
          ASSET_IS_PAGE
        )
      );
    }
    if (!response.ok) {
      yield* drop;
      return yield* refuse(
        errorResponse(
          "The asset could not be downloaded.",
          ASSET_DOWNLOAD_FAILED
        )
      );
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_FILE_SIZE) {
      yield* drop;
      return yield* refuse(fileTooLargeResponse());
    }
    const bytes = yield* Effect.tryPromise(() =>
      readResponseBlobWithinLimit(response, MAX_FILE_SIZE)
    );
    if (!bytes) {
      return yield* refuse(fileTooLargeResponse());
    }
    return {
      bytes,
      fileName: fileNameFromResponse(response, assetUrl),
      mimeType: response.headers.get("content-type") ?? bytes.type,
      source: "context-menu-asset",
    } satisfies FileUploadInput;
  });
  return download.pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "omit",
      redirect: "manual",
    }),
    dependencies.fetchImpl
      ? Effect.provideService(FetchHttpClient.Fetch, dependencies.fetchImpl)
      : identity,
    Effect.catchTag("AssetRefused", ({ result }) => Effect.succeed(result)),
    Effect.orElseSucceed(() =>
      errorResponse("The asset could not be downloaded.", ASSET_DOWNLOAD_FAILED)
    ),
    Effect.withSpan("downloadAssetFile")
  );
};

/** Downloads a file a page shows and saves it as a card. */
export const saveAssetUrlToTeak = (
  assetUrl: string,
  dependencies: FileUploadDependencies & DownloadDependencies = {}
): Effect.Effect<TeakSaveResponse> =>
  Effect.flatMap(downloadAssetFile(assetUrl, dependencies), (file) =>
    "status" in file ? Effect.succeed(file) : saveFileToTeak(file, dependencies)
  );

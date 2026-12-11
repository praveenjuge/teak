import {
  FILES_UPLOAD_MAX_BYTES,
  isValidObjectKey,
} from "@teak/shared/files/storage";
import {
  arxivPdfUrl,
  isArxivHost,
  isArxivPdfUrl,
  parseArxivId,
} from "@teak/shared/utils/arxiv";
import { Effect } from "effect";
import { InvalidOpInput, type OpFailure, runOpEffect } from "../opFailure";
import type { FilesLinkedPdfParams, FilesLinkedPdfResult } from "../protocol";
import { FilesBucket, type R2ReadFailed } from "../services";
import { TEAKBOT_USER_AGENT } from "../userAgent";
import { withFixedLength } from "./containerPool";

const MAX_REDIRECTS = 3;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export const parseLinkedPdfParams = (
  params: Record<string, unknown>
): FilesLinkedPdfParams => {
  const { destinationKey, url } = params;
  if (
    typeof url !== "string" ||
    !isArxivPdfUrl(url) ||
    typeof destinationKey !== "string" ||
    !isValidObjectKey(destinationKey)
  ) {
    throw new InvalidOpInput("invalid_linked_pdf_params");
  }
  return { destinationKey, url };
};

const isAllowedHop = (url: URL) =>
  url.protocol === "https:" && isArxivHost(url.hostname);

const fetchPdf = async (
  url: string,
  fetcher: typeof fetch,
  signal: AbortSignal
): Promise<Response | FilesLinkedPdfResult> => {
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetcher(current.toString(), {
      headers: { accept: "application/pdf", "user-agent": TEAKBOT_USER_AGENT },
      redirect: "manual",
      signal,
    });
    if (response.status < 300 || response.status >= 400) {
      return response;
    }
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    const next = location ? new URL(location, current) : null;
    if (!(next && isAllowedHop(next))) {
      return { reason: "fetch_failed", status: response.status, stored: false };
    }
    current = next;
  }
  return { reason: "fetch_failed", stored: false };
};

/**
 * Downloads the paper's PDF into R2. Never fails: every way the download
 * can go wrong answers `stored: false` with its reason.
 */
const downloadPdf = async (
  env: { BUCKET: R2Bucket },
  params: FilesLinkedPdfParams,
  id: string,
  fetcher: typeof fetch
): Promise<FilesLinkedPdfResult> => {
  let response: Response | FilesLinkedPdfResult;
  try {
    response = await fetchPdf(
      arxivPdfUrl(id),
      fetcher,
      AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    );
  } catch {
    return { reason: "fetch_failed", stored: false };
  }
  if (!(response instanceof Response)) {
    return response;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { reason: "http_error", status: response.status, stored: false };
  }
  const contentType = response.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/pdf") {
    await response.body?.cancel().catch(() => undefined);
    return { reason: "unsupported_type", stored: false };
  }
  const length = Number(response.headers.get("content-length"));
  if (!(response.body && Number.isSafeInteger(length) && length > 0)) {
    await response.body?.cancel().catch(() => undefined);
    return { reason: "fetch_failed", stored: false };
  }
  if (length > FILES_UPLOAD_MAX_BYTES) {
    await response.body.cancel().catch(() => undefined);
    return { reason: "too_large", stored: false };
  }
  try {
    await env.BUCKET.put(
      params.destinationKey,
      withFixedLength(response.body, length),
      { httpMetadata: { contentType } }
    );
  } catch {
    return { reason: "fetch_failed", stored: false };
  }
  return { contentType, reused: false, size: length, stored: true };
};

/**
 * The arXiv paper's PDF stored at `destinationKey`, or the one already
 * there. Fails only on bad params or an R2 read that keeps failing.
 */
export const linkedPdf = (
  env: { BUCKET: R2Bucket },
  params: FilesLinkedPdfParams,
  fetcher: typeof fetch = fetch
): Effect.Effect<FilesLinkedPdfResult, OpFailure | R2ReadFailed> =>
  Effect.gen(function* () {
    const existing = yield* FilesBucket.use((files) =>
      files.head(params.destinationKey)
    ).pipe(Effect.provide(FilesBucket.layer(env.BUCKET)));
    if (existing) {
      return {
        contentType: existing.httpMetadata?.contentType ?? "application/pdf",
        reused: true,
        size: existing.size,
        stored: true,
      };
    }
    const id = parseArxivId(params.url);
    if (!id) {
      return yield* new InvalidOpInput("invalid_linked_pdf_params");
    }
    return yield* Effect.promise(() => downloadPdf(env, params, id, fetcher));
  });

/** `linkedPdf` for async code, throwing what it threw before. */
export const storeLinkedPdf = (
  env: { BUCKET: R2Bucket },
  params: FilesLinkedPdfParams,
  fetcher: typeof fetch = fetch
): Promise<FilesLinkedPdfResult> =>
  runOpEffect(linkedPdf(env, params, fetcher));

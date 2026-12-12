import {
  ARTICLE_IMAGE_MAX_BYTES,
  ARTICLE_IMAGE_MAX_WIDTH,
  ARTICLE_IMAGES_MAX_TOTAL_BYTES,
  articleImageToken,
} from "@teak/shared/article";
import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import {
  isValidObjectKey,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { type Cause, Effect, Result } from "effect";
import {
  FETCHER_ARTICLE_PATH,
  FETCHER_JOB_MAX_BYTES,
  type FetcherArticleJob,
} from "../../fetcher/src/protocol";
import { IMAGES_BINDING_MAX_INPUT_BYTES } from "../images/imagesBinding";
import {
  CONTAINER_START_ALLOWANCE_MS,
  type ContainerError,
  RendererUnavailable,
} from "../media/containerPool";
import {
  discardResponse,
  fetcherJob,
  type LinkFetcherEnv,
} from "../media/linkFetcher";
import { InvalidOpInput, runOpEffect } from "../opFailure";
import {
  FILES_LINK_PAGE_MAX_URL_LENGTH,
  type FilesArticleImage,
  type FilesExtractArticleParams,
  type FilesExtractArticleResult,
} from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services/filesBucket";
import { type ParsedArticle, RASTER_DATA_URI } from "./articleParse";
import { resolveHttpUrl } from "./css";

export type EncodeArticleImage = (image: {
  body: Uint8Array;
  contentType: string;
}) => Effect.Effect<Uint8Array | null, Cause.UnknownError>;

export type ExtractArticleEnv = LinkFetcherEnv & {
  BUCKET: R2Bucket;
  IMAGES?: ImagesBinding;
};

/** Parsing a saved copy is CPU work at a quarter vCPU; a minute is plenty. */
const ARTICLE_TIMEOUT_MS = 60_000 + CONTAINER_START_ALLOWANCE_MS;

const CANDIDATE_IMAGE =
  /\[!\[[^\]]*\]\(teak-candidate:(\d+)(?:\s+"(?:[^"\\]|\\.)*")?\)\]\((?:\\.|[^\\()\s])*(?:\s+"(?:[^"\\]|\\.)*")?\)|!\[[^\]]*\]\(teak-candidate:(\d+)(?:\s+"(?:[^"\\]|\\.)*")?\)/gu;

const decodeDataUri = (
  uri: string
): { body: Uint8Array; contentType: string } | null => {
  const match = RASTER_DATA_URI.exec(uri);
  if (!match?.[1]) {
    return null;
  }
  return Result.try(() => {
    const body = Uint8Array.fromBase64(uri.slice(match[0].length));
    return { body, contentType: match[1].toLowerCase() };
  }).pipe(Result.getOrElse(() => null));
};

const settleImages = (
  markdown: string,
  candidates: Record<string, string>,
  encodeImage: EncodeArticleImage | undefined
) =>
  Effect.gen(function* () {
    const order: number[] = [];
    for (const match of markdown.matchAll(/teak-candidate:(\d+)/gu)) {
      const index = Number(match[1]);
      if (!order.includes(index)) {
        order.push(index);
      }
    }
    const images: FilesArticleImage[] = [];
    const numbers = new Map<number, number>();
    let totalBytes = 0;
    for (const index of order) {
      const decoded = decodeDataUri(candidates[String(index)] ?? "");
      const encoded =
        decoded && encodeImage
          ? yield* encodeImage(decoded).pipe(Effect.orElseSucceed(() => null))
          : null;
      if (
        !encoded ||
        encoded.byteLength === 0 ||
        encoded.byteLength > ARTICLE_IMAGE_MAX_BYTES ||
        totalBytes + encoded.byteLength > ARTICLE_IMAGES_MAX_TOTAL_BYTES
      ) {
        continue;
      }
      totalBytes += encoded.byteLength;
      numbers.set(index, images.length);
      images.push({
        base64: encoded.toBase64(),
        bytes: encoded.byteLength,
        contentType: "image/webp",
      });
    }
    // A dropped image goes, and so does a link that only wrapped it, so it
    // doesn't read as an empty "[](…)".
    const settled = markdown
      .replace(
        CANDIDATE_IMAGE,
        (match, linked: string | undefined, bare: string | undefined) =>
          numbers.has(Number(linked ?? bare)) ? match : ""
      )
      .replace(/teak-candidate:(\d+)/gu, (_match, index: string) => {
        const number = numbers.get(Number(index));
        return number === undefined ? "" : articleImageToken(number);
      });
    return { images, markdown: settled.replace(/\n{3,}/gu, "\n\n").trim() };
  });

/**
 * The article as the op answers it: each image the Markdown keeps, encoded
 * with `encodeImage` (WebP through the Images binding); one that can't be is
 * dropped, with a link that only wrapped it.
 */
export const settleArticle = (
  parsed: ParsedArticle,
  encodeImage: EncodeArticleImage | undefined
): Effect.Effect<FilesExtractArticleResult> =>
  Effect.gen(function* () {
    if (parsed.kind === "none") {
      return parsed;
    }
    const { candidates, markdown: raw, ...rest } = parsed;
    const { images, markdown } = yield* settleImages(
      raw,
      candidates,
      encodeImage
    );
    return { ...rest, images, markdown };
  });

const isParsedArticle = (value: unknown): value is ParsedArticle => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const article = value as Record<string, unknown>;
  if (article.kind === "none") {
    return (
      typeof article.wordCount === "number" &&
      (article.reason === "no_content" ||
        article.reason === "not_readerable" ||
        article.reason === "too_short")
    );
  }
  return (
    article.kind === "article" &&
    typeof article.markdown === "string" &&
    typeof article.truncated === "boolean" &&
    typeof article.wordCount === "number" &&
    !!article.candidates &&
    typeof article.candidates === "object" &&
    Object.values(article.candidates).every((uri) => typeof uri === "string") &&
    ["byline", "dir", "lang", "title"].every(
      (key) => article[key] === undefined || typeof article[key] === "string"
    )
  );
};

export const imagesBindingEncoder = (
  images: ImagesBinding | undefined
): EncodeArticleImage | undefined =>
  images
    ? ({ body }) =>
        Effect.gen(function* () {
          if (body.byteLength > IMAGES_BINDING_MAX_INPUT_BYTES) {
            return null;
          }
          const result = yield* Effect.tryPromise(() =>
            images
              .input(new Response(body).body as ReadableStream)
              .transform({ fit: "scale-down", width: ARTICLE_IMAGE_MAX_WIDTH })
              .output({ format: "image/webp", quality: 82 })
          );
          return new Uint8Array(
            yield* Effect.tryPromise(() => result.response().arrayBuffer())
          );
        })
    : undefined;

export const parseExtractArticleParams = (
  params: Record<string, unknown>
): FilesExtractArticleParams => {
  const { archiveKey, pageUrl } = params;
  if (
    typeof archiveKey !== "string" ||
    !isValidObjectKey(archiveKey) ||
    parseCardObjectKey(archiveKey).role !== PAGE_ARCHIVE_ROLE
  ) {
    throw new InvalidOpInput("invalid_storage_key");
  }
  if (
    typeof pageUrl !== "string" ||
    pageUrl.length > FILES_LINK_PAGE_MAX_URL_LENGTH ||
    !resolveHttpUrl(pageUrl, pageUrl)
  ) {
    throw new InvalidOpInput("invalid_extract_article_params");
  }
  return { archiveKey, pageUrl };
};

/**
 * `extract-article`: the article in a link's saved copy. The link fetcher
 * parses the copy; the Worker reads it, encodes the images it keeps, and
 * writes nothing.
 */
export const extractArticleFromArchive = (
  env: ExtractArticleEnv,
  params: FilesExtractArticleParams
): Effect.Effect<FilesExtractArticleResult, ContainerError | R2ReadFailed> =>
  Effect.gen(function* () {
    const object = yield* FilesBucket.use((files) =>
      files.get(params.archiveKey)
    ).pipe(Effect.provide(FilesBucket.layer(env.BUCKET)));
    if (!object) {
      return { kind: "missing" } as const;
    }
    if (object.size > FETCHER_JOB_MAX_BYTES) {
      yield* Effect.ignore(Effect.tryPromise(() => object.body.cancel()));
      return { kind: "none", reason: "no_content", wordCount: 0 } as const;
    }
    const html = new Uint8Array(
      yield* Effect.tryPromise({
        catch: (cause) => new R2ReadFailed({ cause, key: params.archiveKey }),
        try: () => object.arrayBuffer(),
      })
    );
    const job: FetcherArticleJob = { pageUrl: params.pageUrl };
    const response = yield* fetcherJob(
      env,
      FETCHER_ARTICLE_PATH,
      job,
      html,
      ARTICLE_TIMEOUT_MS
    );
    if (!response.ok) {
      yield* discardResponse(response);
      return yield* new RendererUnavailable(
        `fetcher_status_${response.status}`
      );
    }
    const parsed: unknown = yield* Effect.tryPromise(() =>
      response.json()
    ).pipe(Effect.orElseSucceed(() => null));
    if (!isParsedArticle(parsed)) {
      return yield* new RendererUnavailable("fetcher_bad_response");
    }
    return yield* settleArticle(parsed, imagesBindingEncoder(env.IMAGES));
  });

/** `extractArticleFromArchive` for async code, throwing what it threw. */
export const runExtractArticle = (
  env: ExtractArticleEnv,
  params: FilesExtractArticleParams
): Promise<FilesExtractArticleResult> =>
  runOpEffect(extractArticleFromArchive(env, params));

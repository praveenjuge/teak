import { Effect, Result, Schema } from "effect";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import { InvalidOpInput } from "../ops/opFailure";
import {
  boundedText,
  ObjectKey,
  opInput,
  type RawOpParams,
} from "../ops/opParams";
import {
  FILES_ONBOARDING_ASSET_PATH,
  FILES_ONBOARDING_MAX_FILES,
  type FilesOnboardingCardResult,
  type FilesStoreOnboardingFilesParams,
  type FilesStoreOnboardingFilesResult,
  isOnboardingSourceName,
} from "../protocol";

export interface OnboardingFilesEnv {
  ASSETS?: Fetcher;
  BUCKET: R2Bucket;
}

const MAX_CONTENT_TYPE_LENGTH = 255;
// Only the pathname picks the asset; the host is never contacted.
const ASSET_ORIGIN = "https://assets.local";

const OnboardingFile = Schema.Struct({
  contentType: boundedText(MAX_CONTENT_TYPE_LENGTH),
  key: ObjectKey,
  source: Schema.String.pipe(Schema.refine(isOnboardingSourceName)),
});

const readFile = opInput(OnboardingFile, "invalid_onboarding_file");

const readCards = opInput(
  Schema.Array(
    Schema.Struct({
      files: Schema.Array(Schema.Unknown).check(Schema.isNonEmpty()),
      onboarding: boundedText(100),
    })
  ).check(Schema.isNonEmpty()),
  "invalid_onboarding_cards"
);

export const parseStoreOnboardingFilesParams = Effect.fnUntraced(function* (
  params: RawOpParams
): Effect.fn.Return<FilesStoreOnboardingFilesParams, InvalidOpInput> {
  const cards = yield* Effect.forEach(
    yield* readCards(params.cards),
    ({ files, onboarding }) =>
      Effect.map(Effect.forEach(files, readFile), (parsed) => ({
        files: parsed,
        onboarding,
      }))
  );
  const keys = cards.flatMap((card) => card.files.map((file) => file.key));
  if (
    keys.length > FILES_ONBOARDING_MAX_FILES ||
    new Set(keys).size !== keys.length
  ) {
    return yield* new InvalidOpInput("invalid_onboarding_cards");
  }
  return { cards };
});

export class OnboardingFileFailed extends Schema.TaggedError<OnboardingFileFailed>()(
  "OnboardingFileFailed",
  { cause: Schema.Defect(), message: Schema.String, source: Schema.String }
) {
  static readonly of = (source: string, cause: unknown) =>
    new OnboardingFileFailed({ cause, message: errorMessage(cause), source });
}

const readAsset = Effect.fnUntraced(function* (
  assets: Fetcher,
  source: string
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      assets.fetch(`${ASSET_ORIGIN}${FILES_ONBOARDING_ASSET_PATH}${source}`),
    catch: (cause) => OnboardingFileFailed.of(source, cause),
  });
  if (!response.ok) {
    const body = response.body;
    if (body) {
      yield* Effect.tryPromise(() => body.cancel()).pipe(Effect.ignore);
    }
    return yield* OnboardingFileFailed.of(
      source,
      new Error(`onboarding_file_missing:${source}`)
    );
  }
  return yield* Effect.tryPromise({
    try: () => response.arrayBuffer(),
    catch: (cause) => OnboardingFileFailed.of(source, cause),
  });
});

const storeCard = Effect.fn("storeOnboardingCard")(function* (
  assets: Fetcher,
  bucket: R2Bucket,
  card: FilesStoreOnboardingFilesParams["cards"][number]
): Effect.fn.Return<FilesOnboardingCardResult> {
  const written: string[] = [];
  const settled = yield* Effect.forEach(
    card.files,
    (file) =>
      Effect.gen(function* () {
        const bytes = yield* readAsset(assets, file.source);
        yield* tryCall({
          try: () =>
            bucket.put(file.key, bytes, {
              httpMetadata: { contentType: file.contentType },
            }),
          catch: (cause) => OnboardingFileFailed.of(file.source, cause),
        });
        written.push(file.key);
        return { key: file.key, size: bytes.byteLength };
      }).pipe(Effect.result),
    { concurrency: 8 }
  );
  const failure = settled.find(Result.isFailure);
  if (!failure) {
    return {
      files: settled.flatMap((result) =>
        Result.isSuccess(result) ? [result.success] : []
      ),
      onboarding: card.onboarding,
      stored: true,
    };
  }
  if (written.length > 0) {
    yield* Effect.tryPromise(() => bucket.delete(written)).pipe(Effect.ignore);
  }
  return {
    error: failure.failure.message,
    onboarding: card.onboarding,
    stored: false,
  };
});

export const storeOnboardingFiles = Effect.fn("onboardingFiles")(function* (
  env: OnboardingFilesEnv,
  params: FilesStoreOnboardingFilesParams
): Effect.fn.Return<FilesStoreOnboardingFilesResult> {
  const assets = env.ASSETS;
  if (!assets) {
    return yield* Effect.die(new Error("onboarding_assets_missing"));
  }
  return {
    cards: yield* Effect.forEach(
      params.cards,
      (card) => storeCard(assets, env.BUCKET, card),
      { concurrency: 8 }
    ),
  };
});

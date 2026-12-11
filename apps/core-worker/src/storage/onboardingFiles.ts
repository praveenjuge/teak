import { isValidObjectKey } from "@teak/shared/files/storage";
import { Effect, Result, Schema } from "effect";
import { errorMessage } from "../errors";
import { InvalidOpInput } from "../opFailure";
import {
  FILES_ONBOARDING_ASSET_PATH,
  FILES_ONBOARDING_MAX_FILES,
  type FilesOnboardingCardResult,
  type FilesOnboardingFile,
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

const parseFile = (value: unknown): FilesOnboardingFile => {
  const { contentType, key, source } = (value ?? {}) as Record<string, unknown>;
  if (
    typeof contentType !== "string" ||
    contentType.length === 0 ||
    contentType.length > MAX_CONTENT_TYPE_LENGTH ||
    typeof key !== "string" ||
    !isValidObjectKey(key) ||
    !isOnboardingSourceName(source)
  ) {
    throw new InvalidOpInput("invalid_onboarding_file");
  }
  return { contentType, key, source };
};

export const parseStoreOnboardingFilesParams = (
  params: Record<string, unknown>
): FilesStoreOnboardingFilesParams => {
  const { cards } = params;
  if (!Array.isArray(cards) || cards.length === 0) {
    throw new InvalidOpInput("invalid_onboarding_cards");
  }
  const parsed = cards.map((card) => {
    const { files, onboarding } = (card ?? {}) as Record<string, unknown>;
    if (
      typeof onboarding !== "string" ||
      onboarding.length === 0 ||
      onboarding.length > 100 ||
      !Array.isArray(files) ||
      files.length === 0
    ) {
      throw new InvalidOpInput("invalid_onboarding_cards");
    }
    return { files: files.map(parseFile), onboarding };
  });
  const keys = parsed.flatMap((card) => card.files.map((file) => file.key));
  if (
    keys.length > FILES_ONBOARDING_MAX_FILES ||
    new Set(keys).size !== keys.length
  ) {
    throw new InvalidOpInput("invalid_onboarding_cards");
  }
  return { cards: parsed };
};

/** One onboarding file couldn't be read from the assets or stored. */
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
    yield* Effect.promise(async () => {
      await response.body?.cancel().catch(() => undefined);
    });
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
  // Every file settles before the card does, so the clean-up below sees
  // each one that landed.
  const settled = yield* Effect.forEach(
    card.files,
    (file) =>
      Effect.gen(function* () {
        const bytes = yield* readAsset(assets, file.source);
        yield* Effect.tryPromise({
          try: () =>
            Promise.resolve().then(() =>
              bucket.put(file.key, bytes, {
                httpMetadata: { contentType: file.contentType },
              })
            ),
          catch: (cause) => OnboardingFileFailed.of(file.source, cause),
        });
        written.push(file.key);
        return { key: file.key, size: bytes.byteLength };
      }).pipe(Effect.result),
    { concurrency: "unbounded" }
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
  // A card shows all of its files or none, so drop the ones that landed.
  // The backend registered every key first, so account deletion still finds
  // whatever stays if this fails.
  if (written.length > 0) {
    yield* Effect.tryPromise(() =>
      Promise.resolve().then(() => bucket.delete(written))
    ).pipe(Effect.ignore);
  }
  return {
    error: failure.failure.message,
    onboarding: card.onboarding,
    stored: false,
  };
});

/** Copies each card's onboarding files from the assets into the bucket. */
export const onboardingFiles = Effect.fn("onboardingFiles")(function* (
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
      { concurrency: "unbounded" }
    ),
  };
});

/** `onboardingFiles` as a Promise. */
export const storeOnboardingFiles = (
  env: OnboardingFilesEnv,
  params: FilesStoreOnboardingFilesParams
): Promise<FilesStoreOnboardingFilesResult> =>
  Effect.runPromise(onboardingFiles(env, params));

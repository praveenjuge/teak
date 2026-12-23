import {
  fromWireJson,
  toWireJson,
  type Value,
} from "@teak/api/appApi/wireValue";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import {
  archivedRawSummary,
  RAW_METADATA_MAX_BYTES,
  type RawMetadataKind,
  serializeArchivableRaw,
} from "@teak/shared/storage/rawMetadataJson";
import { Cause, Data, Effect, Result } from "effect";
import { errorMessage } from "../../errors";
import { sha256Hex } from "../../services/crypto";
import {
  call,
  causeOf,
  isNonRetryable,
  StepCallFailed,
  type StepNonRetryable,
} from "../step";
import { type CardJob, ensureObjectOwnership } from "./context";

/** A raw payload could not be read back as it was stored. */
export class RawMetadataUnreadable extends Data.TaggedError(
  "RawMetadataUnreadable"
)<{ readonly message: string }> {}

export const rawMetadataKey = (
  keyPrefix: string,
  card: { _id: string; userId: string },
  kind: RawMetadataKind,
  digest: string
): Result.Result<string, RawMetadataUnreadable> => {
  if (!(/^[a-f0-9]{64}$/.test(digest) && /^[a-z0-9]+$/i.test(card._id))) {
    return Result.fail(
      new RawMetadataUnreadable({ message: "raw_metadata_invalid_key" })
    );
  }
  return Result.succeed(
    `${filesCardKeyPrefix(keyPrefix, card.userId)}/${card._id}/raw-${kind}/${digest}.json`
  );
};

const readArchivedRaw = Effect.fn(function* (
  bucket: R2Bucket,
  key: string,
  digest: string
) {
  const object = yield* call(() => bucket.get(key));
  if (!object) {
    return yield* new RawMetadataUnreadable({
      message: "raw_metadata_read_failed:404",
    });
  }
  if (object.size > RAW_METADATA_MAX_BYTES) {
    yield* Effect.promise(() => object.body.cancel().catch(() => undefined));
    return yield* new RawMetadataUnreadable({
      message: `body_too_large: ${object.size}`,
    });
  }
  const bytes = yield* call(() => object.arrayBuffer());
  const json = yield* Effect.try({
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    catch: (cause) => new StepCallFailed({ cause }),
  });
  if ((yield* sha256Hex(json)) !== digest) {
    return yield* new RawMetadataUnreadable({
      message: "raw_metadata_hash_mismatch",
    });
  }
  return yield* Effect.try({
    try: (): unknown => JSON.parse(json),
    catch: (cause) => new StepCallFailed({ cause }),
  });
});

interface ArchivablePart {
  raw?: unknown;
  rawSha256?: string;
  rawStorageKey?: string;
}

/**
 * The archivable JSON of `raw` as the backend would store it: the RPC drops
 * undefined fields (a selector result without attributes), so the digest
 * matches the one the backend's own archive would compute.
 */
const storedRawJson = (raw: unknown): string | null => {
  if (raw === undefined) {
    return null;
  }
  return Result.try(() =>
    serializeArchivableRaw(fromWireJson(toWireJson(raw as Value)))
  ).pipe(Result.getOrElse(() => null));
};

/**
 * Moves a part's raw provider payload to R2 before the part reaches the backend,
 * so the card stores only the reference and the backend never schedules its own
 * archive. Same rules as `storage/rawMetadataMaintenance:archiveCard`: tiny or
 * non-lossless JSON stays inline, and the object is read back and its hash
 * and JSON checked first. A superseded run (a `NonRetryableError` from the
 * guarded ownership write) ends the step; any other failure keeps the payload
 * inline, which the backend then archives as before.
 */
export const archiveRawMetadata = <T extends ArchivablePart>(
  job: CardJob,
  owner: { keyPrefix: string; userId: string },
  kind: RawMetadataKind,
  part: T
): Effect.Effect<T, StepCallFailed | StepNonRetryable> => {
  const json = storedRawJson(part.raw);
  if (json === null) {
    return Effect.succeed(part);
  }
  return Effect.gen(function* () {
    const digest = yield* sha256Hex(json);
    const key = yield* Effect.fromResult(
      rawMetadataKey(
        owner.keyPrefix,
        { _id: job.cardId, userId: owner.userId },
        kind,
        digest
      )
    );
    yield* ensureObjectOwnership(job, owner.userId, key);
    const bucket = job.env.BUCKET;
    yield* call(() =>
      bucket.put(key, json, {
        httpMetadata: { contentType: "application/json" },
      })
    );
    const restored = yield* readArchivedRaw(bucket, key, digest);
    if (JSON.stringify(restored) !== json) {
      return yield* new RawMetadataUnreadable({
        message: "raw_metadata_roundtrip_mismatch",
      });
    }
    const { raw: _archived, ...rest } = part;
    return {
      ...rest,
      rawSha256: digest,
      rawStorageKey: key,
      ...archivedRawSummary(kind, part.raw),
    } as T;
  }).pipe(
    // Anything but a run that can't go on keeps the payload inline.
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      return isNonRetryable(error)
        ? Effect.failCause(cause as Cause.Cause<StepCallFailed>)
        : Effect.logWarning(
            "[rawMetadata] Archive failed; keeping raw inline",
            {
              kind,
              message: errorMessage(causeOf(error)),
            }
          ).pipe(Effect.as(part));
    })
  );
};

export const hydrateArchivedMetadata = <
  T extends {
    _id: string;
    metadata?: {
      linkCategory?: ArchivablePart;
      linkPreview?: ArchivablePart;
    };
  },
>(
  env: { BUCKET: R2Bucket },
  owner: { keyPrefix: string; userId: string },
  card: T
): Effect.Effect<T, StepCallFailed | RawMetadataUnreadable> =>
  Effect.gen(function* () {
    if (!card.metadata) {
      return card;
    }
    const metadata = { ...card.metadata };
    for (const kind of ["linkPreview", "linkCategory"] as const) {
      const part = metadata[kind];
      if (part && part.raw === undefined && part.rawStorageKey) {
        if (!(part.rawSha256 && /^[a-f0-9]{64}$/.test(part.rawSha256))) {
          return yield* new RawMetadataUnreadable({
            message: "raw_metadata_digest_missing",
          });
        }
        const key = yield* Effect.fromResult(
          rawMetadataKey(
            owner.keyPrefix,
            { _id: card._id, userId: owner.userId },
            kind,
            part.rawSha256
          )
        );
        if (part.rawStorageKey !== key) {
          return yield* new RawMetadataUnreadable({
            message: "raw_metadata_card_namespace_mismatch",
          });
        }
        const raw = yield* readArchivedRaw(env.BUCKET, key, part.rawSha256);
        Object.assign(metadata, { [kind]: { ...part, raw } });
      }
    }
    return { ...card, metadata };
  });

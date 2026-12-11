import {
  MAX_IMPORT_ARCHIVE_BYTES,
  MAX_IMPORT_FILE_BYTES,
} from "@teak/shared/files/limits";
import { isValidObjectKey } from "@teak/shared/files/storage";
import { isSafeArchivePath } from "@teak/shared/import/validate";
import { Effect, Stream } from "effect";
import { Inflate } from "fflate";
import { InvalidOpInput, OpFailure } from "../opFailure";
import { R2ReadFailed } from "../services/filesBucket";
import { R2WriteFailed } from "./objectOps";

// A ranged ZIP reader over R2, as Effects: an archive that isn't a ZIP Teak
// reads fails with `OpFailure`, and a bucket call that throws with
// `R2ReadFailed` or `R2WriteFailed`. The Promise exports at the end are for
// code that isn't on Effect yet; they reject as the binding threw.

/** Why a ZIP can't be read: the archive's fault or the bucket's. */
export type ZipError = OpFailure | R2ReadFailed;

const parseFailed = () => new OpFailure("archive_parse_failed");

// ZIP names without the UTF-8 flag use the standard DOS code page.
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\xa0";
const decodeZipName = (
  bytes: Uint8Array,
  flags: number
): Effect.Effect<string, OpFailure> =>
  Math.floor(flags / 2048) % 2 === 1
    ? Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
            bytes
          ),
        catch: () => new InvalidOpInput("invalid_archive_filename"),
      })
    : Effect.succeed(
        Array.from(bytes, (byte) =>
          byte < 128 ? String.fromCharCode(byte) : CP437_HIGH[byte - 128]
        ).join("")
      );

export class ArchiveEntryTooLargeError extends OpFailure {
  constructor() {
    super("entry_too_large", {
      message: "Expanded ZIP entry exceeds its limit",
    });
  }
}
export interface ZipCentralEntry {
  compressedSize: number;
  compressionMethod: number;
  flags?: number;
  localHeaderOffset: number;
  name: string;
  uncompressedSize: number;
}
interface EocdRecord {
  cdOffset: number;
  cdSize: number;
  entryCount: number;
  offset: number;
}
const EOCD_WINDOW = 22 + 65_535;
const MAX_DIRECTORY = 32 * 1024 * 1024;
const MAX_ENTRIES = 20_002;
const MAX_RATIO = 100;
const u16 = (b: Uint8Array, i: number) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(i, true);
const u32 = (b: Uint8Array, i: number) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(i, true);
const u64 = (b: Uint8Array, i: number): Effect.Effect<number, OpFailure> => {
  const n = Number(
    new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(i, true)
  );
  return Number.isSafeInteger(n)
    ? Effect.succeed(n)
    : Effect.fail(parseFailed());
};

const r2Read = <A>(key: string, run: () => A | PromiseLike<A>) =>
  Effect.tryPromise({
    // A test bucket can answer synchronously.
    try: () => Promise.resolve().then(run),
    catch: (cause) => new R2ReadFailed({ cause, key }),
  });

/** Discards an object's body we won't read, as a cleanup that can't fail. */
const cancelBody = (object: R2ObjectBody) =>
  Effect.promise(() => object.body.cancel().catch(() => undefined));

/** `length` bytes of the object from `offset`, all of them or a failure. */
export const zipRange = Effect.fnUntraced(function* (
  bucket: R2Bucket,
  key: string,
  offset: number,
  length: number,
  etag?: string
): Effect.fn.Return<Uint8Array, ZipError> {
  if (
    !(Number.isSafeInteger(offset) && Number.isSafeInteger(length)) ||
    offset < 0 ||
    length < 0 ||
    length > MAX_DIRECTORY
  ) {
    return yield* parseFailed();
  }
  if (!length) {
    return new Uint8Array();
  }
  const object = yield* r2Read(key, () =>
    bucket.get(key, { range: { offset, length } })
  );
  if (!object) {
    return yield* new OpFailure("source_not_found");
  }
  if (etag && etag !== object.httpEtag) {
    yield* cancelBody(object);
    return yield* new OpFailure("source_changed");
  }
  const bytes = new Uint8Array(yield* r2Read(key, () => object.arrayBuffer()));
  if (bytes.length !== length) {
    return yield* parseFailed();
  }
  return bytes;
});

/** The end of central directory record in an archive's `tail`, if any. */
export const zipEocd = Effect.fnUntraced(function* (
  tail: Uint8Array
): Effect.fn.Return<EocdRecord | null, OpFailure> {
  for (
    let i = tail.length - 22;
    i >= Math.max(0, tail.length - EOCD_WINDOW);
    i--
  ) {
    if (
      u32(tail, i) !== 0x06_05_4b_50 ||
      i + 22 + u16(tail, i + 20) !== tail.length
    ) {
      continue;
    }
    if (
      u16(tail, i + 4) !== 0 ||
      u16(tail, i + 6) !== 0 ||
      u16(tail, i + 8) !== u16(tail, i + 10)
    ) {
      return yield* parseFailed();
    }
    return {
      entryCount: u16(tail, i + 10),
      cdSize: u32(tail, i + 12),
      cdOffset: u32(tail, i + 16),
      offset: i,
    };
  }
  return null;
});

/** The `count` entries of a central directory. */
export const zipCentralDirectory = Effect.fnUntraced(function* (
  bytes: Uint8Array,
  count: number
): Effect.fn.Return<ZipCentralEntry[], OpFailure> {
  if (count > MAX_ENTRIES) {
    return yield* new InvalidOpInput("invalid_archive_entry_count");
  }
  const entries: ZipCentralEntry[] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== 0x02_01_4b_50) {
      return yield* parseFailed();
    }
    const nl = u16(bytes, offset + 28),
      el = u16(bytes, offset + 30),
      cl = u16(bytes, offset + 32);
    const end = offset + 46 + nl + el + cl;
    if (end > bytes.length) {
      return yield* parseFailed();
    }
    const flags = u16(bytes, offset + 8);
    const entry: ZipCentralEntry = {
      name: yield* decodeZipName(
        bytes.subarray(offset + 46, offset + 46 + nl),
        flags
      ),
      compressionMethod: u16(bytes, offset + 10),
      compressedSize: u32(bytes, offset + 20),
      uncompressedSize: u32(bytes, offset + 24),
      localHeaderOffset: u32(bytes, offset + 42),
      flags,
    };
    let disk = u16(bytes, offset + 34);
    for (let x = offset + 46 + nl; x < offset + 46 + nl + el; ) {
      if (x + 4 > offset + 46 + nl + el) {
        return yield* parseFailed();
      }
      const tag = u16(bytes, x),
        len = u16(bytes, x + 2),
        next = x + 4 + len;
      if (next > offset + 46 + nl + el) {
        return yield* parseFailed();
      }
      if (tag === 1) {
        let z = x + 4;
        for (const field of [
          "uncompressedSize",
          "compressedSize",
          "localHeaderOffset",
        ] as const) {
          if (entry[field] === 0xff_ff_ff_ff) {
            if (z + 8 > next) {
              return yield* parseFailed();
            }
            entry[field] = yield* u64(bytes, z);
            z += 8;
          }
        }
        if (disk === 0xff_ff) {
          if (z + 4 > next) {
            return yield* parseFailed();
          }
          disk = u32(bytes, z);
        }
      }
      x = next;
    }
    if (
      disk !== 0 ||
      [
        entry.compressedSize,
        entry.uncompressedSize,
        entry.localHeaderOffset,
      ].includes(0xff_ff_ff_ff)
    ) {
      return yield* parseFailed();
    }
    entries.push(entry);
    offset = end;
  }
  if (offset !== bytes.length) {
    return yield* parseFailed();
  }
  return entries;
});

export interface ZipDirectory {
  cdOffset: number;
  entries: ZipCentralEntry[];
  size: number;
  sourceEtag: string;
}

/** The archive's directory, every entry checked as safe to read. */
export const zipDirectory = Effect.fn("zipDirectory")(function* (
  bucket: R2Bucket,
  key: string,
  expectedEtag?: string
): Effect.fn.Return<ZipDirectory, ZipError> {
  const meta = yield* r2Read(key, () => bucket.head(key));
  if (!meta) {
    return yield* new OpFailure("source_not_found");
  }
  if (expectedEtag && meta.httpEtag !== expectedEtag) {
    return yield* new OpFailure("source_changed");
  }
  if (meta.size < 22 || meta.size > MAX_IMPORT_ARCHIVE_BYTES) {
    return yield* parseFailed();
  }
  const len = Math.min(meta.size, EOCD_WINDOW),
    start = meta.size - len;
  const tail = yield* zipRange(bucket, key, start, len, meta.httpEtag);
  const eocd = yield* zipEocd(tail);
  if (!eocd) {
    return yield* parseFailed();
  }
  let { cdOffset, cdSize, entryCount } = eocd;
  if (
    cdOffset === 0xff_ff_ff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    entryCount === 0xff_ff
  ) {
    const locator = yield* zipRange(
      bucket,
      key,
      start + eocd.offset - 20,
      20,
      meta.httpEtag
    );
    if (
      u32(locator, 0) !== 0x07_06_4b_50 ||
      u32(locator, 4) !== 0 ||
      u32(locator, 16) !== 1
    ) {
      return yield* parseFailed();
    }
    const zip64 = yield* zipRange(
      bucket,
      key,
      yield* u64(locator, 8),
      56,
      meta.httpEtag
    );
    if (
      u32(zip64, 0) !== 0x06_06_4b_50 ||
      (yield* u64(zip64, 4)) < 44 ||
      u32(zip64, 16) !== 0 ||
      u32(zip64, 20) !== 0 ||
      (yield* u64(zip64, 24)) !== (yield* u64(zip64, 32))
    ) {
      return yield* parseFailed();
    }
    entryCount = yield* u64(zip64, 32);
    cdSize = yield* u64(zip64, 40);
    cdOffset = yield* u64(zip64, 48);
  }
  if (
    cdSize > MAX_DIRECTORY ||
    cdOffset + cdSize > start + eocd.offset ||
    entryCount > MAX_ENTRIES
  ) {
    return yield* parseFailed();
  }
  const entries = yield* zipCentralDirectory(
    yield* zipRange(bucket, key, cdOffset, cdSize, meta.httpEtag),
    entryCount
  );
  const names = new Set<string>();
  let expanded = 0;
  for (const entry of entries) {
    if (
      !isSafeArchivePath(entry.name) ||
      /^[a-z]:/iu.test(entry.name) ||
      entry.name.split("/").includes(".") ||
      (entry.flags ?? 0) % 2 !== 0 ||
      names.has(entry.name) ||
      ![0, 8].includes(entry.compressionMethod)
    ) {
      return yield* new InvalidOpInput("invalid_archive_entry");
    }
    names.add(entry.name);
    expanded += entry.uncompressedSize;
    if (
      expanded > MAX_IMPORT_ARCHIVE_BYTES ||
      entry.localHeaderOffset + 30 > cdOffset
    ) {
      return yield* new InvalidOpInput("invalid_archive_expanded_size");
    }
  }
  return { entries, sourceEtag: meta.httpEtag, size: meta.size, cdOffset };
});

/** An fflate malformed-stream error, which carries a numeric code. */
const isInflateError = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "number";

/**
 * The entry's expanded bytes as a stream, read from R2 as it is pulled. A
 * size failure or malformed DEFLATE input fails the stream with an
 * `OpFailure`; so does a body whose sizes don't match the directory's.
 */
export const zipEntryStream = (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  limit: number,
  maxRatio = MAX_RATIO
): Stream.Stream<Uint8Array, ZipError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      if (entry.uncompressedSize > limit) {
        return yield* new ArchiveEntryTooLargeError();
      }
      if (
        entry.compressedSize > limit + 65_536 ||
        (entry.compressedSize === 0
          ? entry.uncompressedSize !== 0
          : entry.uncompressedSize / entry.compressedSize > maxRatio)
      ) {
        return yield* new InvalidOpInput("invalid_archive_compression_ratio");
      }
      const header = yield* zipRange(
        bucket,
        key,
        entry.localHeaderOffset,
        30,
        directory.sourceEtag
      );
      if (
        u32(header, 0) !== 0x04_03_4b_50 ||
        u16(header, 8) !== entry.compressionMethod ||
        u16(header, 6) !== entry.flags
      ) {
        return yield* parseFailed();
      }
      const nl = u16(header, 26),
        extra = u16(header, 28),
        start = entry.localHeaderOffset + 30 + nl + extra;
      if (start + entry.compressedSize > directory.cdOffset) {
        return yield* parseFailed();
      }
      const name = yield* decodeZipName(
        yield* zipRange(
          bucket,
          key,
          entry.localHeaderOffset + 30,
          nl,
          directory.sourceEtag
        ),
        entry.flags ?? 0
      );
      if (name !== entry.name) {
        return yield* parseFailed();
      }
      let total = 0;
      // What the last fed chunk expanded to, handed on before the next.
      let expanded: Uint8Array[] = [];
      const accept = (chunk: Uint8Array) => {
        total += chunk.length;
        if (total > limit || total > entry.uncompressedSize) {
          throw new ArchiveEntryTooLargeError();
        }
        expanded.push(chunk);
      };
      const inflater =
        entry.compressionMethod === 8 ? new Inflate(accept) : null;
      // Feeds one chunk on and answers what it expanded to: a size failure
      // or malformed DEFLATE input fails the read.
      const feed = (chunk: Uint8Array, final: boolean) =>
        Effect.suspend(() => {
          expanded = [];
          try {
            if (inflater) {
              inflater.push(chunk, final);
            } else {
              accept(chunk);
            }
            return Effect.succeed(expanded);
          } catch (error) {
            if (error instanceof OpFailure) {
              return Effect.fail(error);
            }
            return isInflateError(error)
              ? Effect.fail(
                  new OpFailure("archive_parse_failed", { cause: error })
                )
              : Effect.die(error);
          }
        });
      // Small compressed chunks bound even a malicious DEFLATE expansion
      // before the size check runs. Never trust the central directory's
      // declared size.
      const object = entry.compressedSize
        ? yield* r2Read(key, () =>
            bucket.get(key, {
              range: { offset: start, length: entry.compressedSize },
            })
          )
        : null;
      if (entry.compressedSize && !object) {
        return yield* new OpFailure("source_not_found");
      }
      if (object && object.httpEtag !== directory.sourceEtag) {
        yield* cancelBody(object);
        return yield* new OpFailure("source_changed");
      }
      let read = 0;
      const body: Stream.Stream<Uint8Array, ZipError> = object
        ? Stream.fromReadableStream({
            evaluate: () => object.body,
            onError: (cause) => new R2ReadFailed({ cause, key }),
          }).pipe(
            Stream.mapEffect((value: Uint8Array) =>
              Effect.gen(function* () {
                read += value.length;
                if (read > entry.compressedSize) {
                  return yield* parseFailed();
                }
                const out: Uint8Array[] = [];
                for (let i = 0; i < value.length; i += 1024) {
                  out.push(
                    ...(yield* feed(value.subarray(i, i + 1024), false))
                  );
                }
                return out;
              })
            ),
            Stream.flattenIterable
          )
        : Stream.empty;
      const end = Effect.gen(function* () {
        const out = inflater ? yield* feed(new Uint8Array(), true) : [];
        if (read !== entry.compressedSize || total !== entry.uncompressedSize) {
          return yield* parseFailed();
        }
        return out;
      });
      return Stream.concat(
        body,
        Stream.fromEffect(end).pipe(Stream.flattenIterable)
      );
    })
  );

/**
 * Hands the entry's expanded bytes to `consume`, chunk by chunk. What
 * `consume` throws ends the read as a defect, so a Promise caller sees it
 * as thrown.
 */
export const zipEntryChunks = Effect.fn("zipEntryChunks")(function* (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  limit: number,
  consume: (chunk: Uint8Array) => void,
  maxRatio = MAX_RATIO
): Effect.fn.Return<void, ZipError> {
  yield* zipEntryStream(bucket, key, directory, entry, limit, maxRatio).pipe(
    Stream.runForEach((chunk) => Effect.sync(() => consume(chunk)))
  );
});

/** The entry's expanded bytes, at most `limit` of them. */
export const zipEntry = Effect.fn("zipEntry")(function* (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  limit: number,
  maxRatio = MAX_RATIO
): Effect.fn.Return<Uint8Array, ZipError> {
  if (entry.uncompressedSize > limit) {
    return yield* new ArchiveEntryTooLargeError();
  }
  const bytes = new Uint8Array(entry.uncompressedSize);
  let offset = 0;
  yield* zipEntryChunks(
    bucket,
    key,
    directory,
    entry,
    limit,
    (chunk) => {
      bytes.set(chunk, offset);
      offset += chunk.length;
    },
    maxRatio
  );
  return bytes;
});

export interface ExtractZipEntryRequest {
  contentType?: string;
  destinationKey: string;
  path: string;
}

/** Copies up to 50 of the archive's entries to their own objects. */
export const extractZipEntriesEffect = Effect.fn("extractZipEntries")(
  function* (
    bucket: R2Bucket,
    archiveKey: string,
    requested: unknown[],
    expectedEtag?: string
  ): Effect.fn.Return<
    Array<{ bytes: number; destinationKey: string; path: string }>,
    ZipError | R2WriteFailed
  > {
    if (
      !(
        isValidObjectKey(archiveKey) &&
        Array.isArray(requested) &&
        requested.length
      ) ||
      requested.length > 50
    ) {
      return yield* new InvalidOpInput("invalid_extract_batch");
    }
    const namespace = (key: string) =>
      key
        .split("/")
        .slice(0, key.startsWith("dev/") ? 3 : 2)
        .join("/");
    const validated: ExtractZipEntryRequest[] = [];
    for (const value of requested) {
      const item = value as ExtractZipEntryRequest | null;
      if (
        !item ||
        typeof item.path !== "string" ||
        !isSafeArchivePath(item.path) ||
        typeof item.destinationKey !== "string" ||
        !isValidObjectKey(item.destinationKey) ||
        item.destinationKey === archiveKey ||
        !item.destinationKey.startsWith(`${namespace(archiveKey)}/`) ||
        (item.contentType !== undefined &&
          (typeof item.contentType !== "string" ||
            item.contentType.length > 255))
      ) {
        return yield* new InvalidOpInput("invalid_extract_entry");
      }
      validated.push(item);
    }
    const directory = yield* zipDirectory(bucket, archiveKey, expectedEtag);
    const byName = new Map(
      directory.entries.map((entry) => [entry.name, entry])
    );
    const result: Array<{
      bytes: number;
      destinationKey: string;
      path: string;
    }> = [];
    for (const item of validated) {
      const entry = byName.get(item.path);
      if (!entry || entry.name.endsWith("/")) {
        return yield* new InvalidOpInput("invalid_archive_entry");
      }
      const bytes = yield* zipEntry(
        bucket,
        archiveKey,
        directory,
        entry,
        MAX_IMPORT_FILE_BYTES
      );
      yield* Effect.tryPromise({
        try: () =>
          Promise.resolve().then(() =>
            bucket.put(item.destinationKey, bytes, {
              httpMetadata: {
                contentType: item.contentType ?? "application/octet-stream",
              },
              customMetadata: { sourceEtag: directory.sourceEtag },
            })
          ),
        catch: (cause) =>
          new R2WriteFailed({ cause, key: item.destinationKey }),
      });
      result.push({
        bytes: bytes.length,
        destinationKey: item.destinationKey,
        path: item.path,
      });
    }
    return result;
  }
);

// For code that isn't on Effect yet: each rejects with the `OpFailure`, or
// with what the bucket threw.

const run = <A>(
  effect: Effect.Effect<A, OpFailure | R2ReadFailed | R2WriteFailed>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.catchTag(["R2ReadFailed", "R2WriteFailed"], (failed) =>
        Effect.die(failed.cause)
      )
    )
  );

/** `zipRange` as a Promise. */
export const rangeRead = (
  bucket: R2Bucket,
  key: string,
  offset: number,
  length: number,
  etag?: string
): Promise<Uint8Array> => run(zipRange(bucket, key, offset, length, etag));

/** `zipEocd`, run synchronously: it throws the `OpFailure`. */
export const findEocd = (tail: Uint8Array): EocdRecord | null =>
  Effect.runSync(zipEocd(tail));

/** `zipCentralDirectory`, run synchronously: it throws the `OpFailure`. */
export const parseCentralDirectory = (
  bytes: Uint8Array,
  count: number
): ZipCentralEntry[] => Effect.runSync(zipCentralDirectory(bytes, count));

/** `zipDirectory` as a Promise. */
export const readZipDirectory = (
  bucket: R2Bucket,
  key: string,
  expectedEtag?: string
): Promise<ZipDirectory> => run(zipDirectory(bucket, key, expectedEtag));

/** `zipEntryChunks` as a Promise. */
export const consumeZipEntry = (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  limit: number,
  consume: (chunk: Uint8Array) => void,
  maxRatio = MAX_RATIO
): Promise<void> =>
  run(zipEntryChunks(bucket, key, directory, entry, limit, consume, maxRatio));

/** `zipEntry` as a Promise. */
export const readZipEntry = (
  bucket: R2Bucket,
  key: string,
  directory: ZipDirectory,
  entry: ZipCentralEntry,
  limit: number,
  maxRatio = MAX_RATIO
): Promise<Uint8Array> =>
  run(zipEntry(bucket, key, directory, entry, limit, maxRatio));

/** `extractZipEntriesEffect` as a Promise. */
export const extractZipEntries = (
  bucket: R2Bucket,
  archiveKey: string,
  requested: unknown[],
  expectedEtag?: string
): Promise<Array<{ bytes: number; destinationKey: string; path: string }>> =>
  run(extractZipEntriesEffect(bucket, archiveKey, requested, expectedEtag));

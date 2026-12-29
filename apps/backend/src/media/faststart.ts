import { Effect, Schema } from "effect";
import { tryCall } from "../boundary/call";
import { withFixedLength } from "./containerPool";

// An MP4 or MOV can't play before its index (`moov`) is read. Phones write the
// index last, so a player first reads the start, then the end, then the start
// again. This stores such a file with the index first, as `ffmpeg -movflags
// +faststart` does: the same bytes in another order, and the index's offsets
// into the media moved by its own length. Anything unusual is left as it is.

/** A player finds the index as fast in a file this small. */
const SMALLEST_BYTES = 256 * 1024;
const LARGEST_INDEX_BYTES = 16 * 1024 * 1024;
const MOST_BOXES = 16;
const HEADER_BYTES = 16;
const UINT32 = 2 ** 32;

/** Boxes that hold the chunk offsets, from the index down. */
const CONTAINERS = new Set(["trak", "mdia", "minf", "stbl"]);
/** Boxes that point into the file in ways this doesn't rewrite. */
const POINTS_ELSEWHERE = new Set(["cmov", "mvex", "saio", "iloc"]);
const KNOWN_TOP_LEVEL = new Set([
  "ftyp",
  "free",
  "skip",
  "wide",
  "mdat",
  "moov",
  "uuid",
]);

/** Why a file is stored as it came. */
class LeftAsIs extends Schema.TaggedError<LeftAsIs>()("LeftAsIs", {
  reason: Schema.String,
}) {}

const leave = (reason: string) => new LeftAsIs({ reason });

interface Box {
  readonly end: number;
  /** Where its content starts, after the header. */
  readonly inside: number;
  readonly start: number;
  readonly type: string;
}

/** The box whose header is at `at` in `view`, itself at `base` in the file. */
const boxAt = (
  view: DataView,
  at: number,
  limit: number,
  base = 0
): Box | null => {
  if (at + 8 > view.byteLength) {
    return null;
  }
  const type = String.fromCharCode(
    ...[4, 5, 6, 7].map((offset) => view.getUint8(at + offset))
  );
  let size = view.getUint32(at);
  let header = 8;
  if (size === 1) {
    if (at + HEADER_BYTES > view.byteLength) {
      return null;
    }
    size = Number(view.getBigUint64(at + 8));
    header = HEADER_BYTES;
  } else if (size === 0) {
    size = limit - (base + at);
  }
  const start = base + at;
  return size >= header && start + size <= limit
    ? { end: start + size, inside: start + header, start, type }
    : null;
};

/** Adds `by` to every chunk offset in the index that points past `from`. */
const movedOffsets = (
  index: Uint8Array,
  from: number,
  to: number,
  by: number
): Uint8Array | LeftAsIs => {
  const moved = index.slice();
  const view = new DataView(moved.buffer);
  let tables = 0;
  const shifted = (offset: number) =>
    offset >= from && offset < to ? offset + by : offset;
  const table = ({ end, inside, type }: Box): LeftAsIs | null => {
    const width = type === "stco" ? 4 : 8;
    const first = inside + 8;
    const count = first <= end ? view.getUint32(inside + 4) : -1;
    if (count < 0 || first + count * width > end) {
      return leave("index_unreadable");
    }
    tables += 1;
    for (let entry = 0; entry < count; entry += 1) {
      const at = first + entry * width;
      if (width === 8) {
        const offset = shifted(Number(view.getBigUint64(at)));
        view.setBigUint64(at, BigInt(offset));
        continue;
      }
      const offset = shifted(view.getUint32(at));
      if (offset >= UINT32) {
        return leave("offset_too_large");
      }
      view.setUint32(at, offset);
    }
    return null;
  };
  const walk = (start: number, end: number): LeftAsIs | null => {
    let at = start;
    while (at + 8 <= end) {
      const box = boxAt(view, at, end);
      if (!box) {
        return leave("index_unreadable");
      }
      if (POINTS_ELSEWHERE.has(box.type)) {
        return leave(box.type);
      }
      let problem: LeftAsIs | null = null;
      if (box.type === "stco" || box.type === "co64") {
        problem = table(box);
      } else if (CONTAINERS.has(box.type)) {
        problem = walk(box.inside, box.end);
      }
      if (problem) {
        return problem;
      }
      at = box.end;
    }
    return null;
  };
  const whole = boxAt(view, 0, moved.byteLength);
  const problem = whole
    ? walk(whole.inside, whole.end)
    : leave("index_unreadable");
  return problem ?? (tables > 0 ? moved : leave("no_offsets"));
};

/** Part of the very object that was checked. */
const streamOf = Effect.fnUntraced(function* (
  bucket: Pick<R2Bucket, "get">,
  key: string,
  etag: string,
  offset: number,
  length: number
) {
  const part = yield* tryCall({
    try: () =>
      bucket.get(key, {
        onlyIf: { etagMatches: etag },
        range: { length, offset },
      }),
    catch: () => leave("read_failed"),
  });
  return part && "body" in part ? part.body : yield* leave("source_changed");
});

const bytesOf = Effect.fnUntraced(function* (
  bucket: Pick<R2Bucket, "get">,
  key: string,
  etag: string,
  offset: number,
  length: number
) {
  const part = yield* streamOf(bucket, key, etag, offset, length);
  return new Uint8Array(
    yield* tryCall({
      try: () => new Response(part).arrayBuffer(),
      catch: () => leave("read_failed"),
    })
  );
});

const topLevelBoxes = Effect.fnUntraced(function* (
  bucket: Pick<R2Bucket, "get">,
  source: { etag: string; key: string; size: number }
) {
  const boxes: Box[] = [];
  let at = 0;
  while (at < source.size) {
    if (boxes.length >= MOST_BOXES) {
      return yield* leave("too_many_boxes");
    }
    const header = yield* bytesOf(
      bucket,
      source.key,
      source.etag,
      at,
      Math.min(HEADER_BYTES, source.size - at)
    );
    const box = boxAt(new DataView(header.buffer), 0, source.size, at);
    if (!box) {
      return yield* leave("not_boxes");
    }
    if (!KNOWN_TOP_LEVEL.has(box.type) || (at === 0 && box.type !== "ftyp")) {
      return yield* leave(`has_${box.type}`);
    }
    boxes.push(box);
    // Already in the order a player wants: the usual case for a made video.
    if (box.type === "moov" && !boxes.some(({ type }) => type === "mdat")) {
      return yield* leave("index_first");
    }
    at = box.end;
  }
  return boxes;
});

const isMovie = (contentType: string | undefined): boolean =>
  /^(?:video|audio)\/(?:mp4|quicktime|x-m4v|m4a|x-m4a)\b/iu.test(
    contentType ?? ""
  );

/**
 * The stored movie with its index first, as a stream of the same length, or
 * null for a file that has it there already or that this can't reorder.
 */
export const indexFirst = Effect.fn("media.indexFirst")(
  function* (
    bucket: Pick<R2Bucket, "get">,
    source: { contentType?: string; etag: string; key: string; size: number }
  ) {
    if (!isMovie(source.contentType) || source.size < SMALLEST_BYTES) {
      return null;
    }
    const { etag, key, size } = source;
    const boxes = yield* topLevelBoxes(bucket, source);
    const media = boxes.find(({ type }) => type === "mdat");
    const indexes = boxes.filter(({ type }) => type === "moov");
    const [index] = indexes;
    if (!(media && index) || indexes.length > 1) {
      return yield* leave("no_index");
    }
    const length = index.end - index.start;
    if (length > LARGEST_INDEX_BYTES) {
      return yield* leave("index_too_large");
    }
    const moved = movedOffsets(
      yield* bytesOf(bucket, key, etag, index.start, length),
      media.start,
      index.start,
      length
    );
    if (moved instanceof LeftAsIs) {
      return yield* moved;
    }
    const head = yield* bytesOf(bucket, key, etag, 0, media.start);
    const tail =
      index.end < size
        ? yield* bytesOf(bucket, key, etag, index.end, size - index.end)
        : new Uint8Array();
    const between = yield* streamOf(
      bucket,
      key,
      etag,
      media.start,
      index.start - media.start
    );
    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    const write = (...parts: Uint8Array[]) =>
      Effect.acquireUseRelease(
        Effect.sync(() => writable.getWriter()),
        (writer) =>
          Effect.forEach(
            parts,
            (part) => Effect.tryPromise(() => writer.write(part)),
            { discard: true }
          ),
        (writer) => Effect.sync(() => writer.releaseLock())
      );
    // A failure errors the stream, and the put that reads it fails with it.
    yield* write(head, moved).pipe(
      Effect.andThen(
        Effect.tryPromise(() =>
          between.pipeTo(writable, { preventClose: true })
        )
      ),
      Effect.andThen(write(tail)),
      Effect.andThen(Effect.tryPromise(() => writable.close())),
      Effect.catch((error) =>
        Effect.ignore(Effect.tryPromise(() => writable.abort(error)))
      ),
      Effect.forkDetach
    );
    return withFixedLength(readable, size);
  },
  Effect.catchTag("LeftAsIs", () => Effect.succeed(null))
);

import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { FilesOpsEnv } from "../ops/ops";
import { uploadFinalized } from "../storage/objectOps";
import { FakeBucket } from "../test/testsupport";

const SOURCE = "users/u1/cards/pending/file/clip.mp4";
const DESTINATION = "users/u1/cards/stored/file/clip.mp4";

const u32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};
const joined = (...parts: Uint8Array[]) =>
  Uint8Array.from(parts.flatMap((part) => Array.from(part)));
const box = (type: string, ...content: Uint8Array[]) => {
  const inside = joined(...content);
  return joined(u32(inside.length + 8), new TextEncoder().encode(type), inside);
};
const track = (table: Uint8Array) =>
  box("trak", box("mdia", box("minf", box("stbl", table))));

const FTYP = box("ftyp", new TextEncoder().encode("mp42"), u32(0));
/** Media over the size worth reordering, with a mark at two known places. */
const MEDIA = new Uint8Array(300 * 1024);
MEDIA.set([1, 2, 3, 4], 0);
MEDIA.set([5, 6, 7, 8], 200_000);
const FIRST = FTYP.length + 8;
const SECOND = FIRST + 200_000;
const index = (...more: Uint8Array[]) =>
  box(
    "moov",
    track(box("stco", u32(0), u32(1), u32(FIRST))),
    track(box("co64", u32(0), u32(1), u32(0), u32(SECOND))),
    ...more
  );

/** A file as the backend stores it once it has landed. */
const storedAs = Effect.fnUntraced(function* (
  bytes: Uint8Array,
  contentType = "video/mp4"
) {
  const bucket = new FakeBucket();
  bucket.objects.set(SOURCE, { bytes, httpMetadata: { contentType } });
  const result = yield* uploadFinalized(
    { BUCKET: bucket } as unknown as FilesOpsEnv,
    {
      destinationKey: DESTINATION,
      expectedEtag: null,
      expectedSize: bytes.length,
      readText: false,
      sourceKey: SOURCE,
    }
  );
  expect(result.storedFileSize).toBe(bytes.length);
  return bucket.objects.get(DESTINATION)?.bytes ?? new Uint8Array();
});

const typesOf = (bytes: Uint8Array) => {
  const types: string[] = [];
  for (let at = 0; at < bytes.length;) {
    types.push(new TextDecoder().decode(bytes.subarray(at + 4, at + 8)));
    at += new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);
  }
  return types;
};

describe("a movie with its index last", () => {
  it.live("is stored with it first, still pointing at the same media", () =>
    Effect.gen(function* () {
      const tail = box("free", u32(9));
      const phone = joined(FTYP, box("mdat", MEDIA), index(), tail);
      const stored = yield* storedAs(phone);
      expect(stored.length).toBe(phone.length);
      expect(typesOf(stored)).toEqual(["ftyp", "moov", "mdat", "free"]);
      const view = new DataView(stored.buffer);
      const text = new TextDecoder("latin1").decode(stored);
      const first = view.getUint32(text.indexOf("stco") + 12);
      const second = Number(view.getBigUint64(text.indexOf("co64") + 12));
      expect([...stored.subarray(first, first + 4)]).toEqual([1, 2, 3, 4]);
      expect([...stored.subarray(second, second + 4)]).toEqual([5, 6, 7, 8]);
    })
  );

  it.live.each([
    ["has it first already", joined(FTYP, index(), box("mdat", MEDIA))],
    [
      "comes in fragments",
      joined(FTYP, box("mdat", MEDIA), index(box("mvex"))),
    ],
    [
      "has a box Teak doesn't know",
      joined(FTYP, box("meta"), box("mdat", MEDIA), index()),
    ],
    ["is cut short", joined(FTYP, box("mdat", MEDIA), index()).slice(0, -9)],
    ["isn't one at all", MEDIA],
  ])("is stored as it came when it %s", ([, bytes]) =>
    Effect.gen(function* () {
      expect(yield* storedAs(bytes)).toEqual(bytes);
    })
  );
});

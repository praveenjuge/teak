import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { JobError } from "./errors";
import { encodeManifest } from "./manifest";
import {
  audioParams,
  pdfPageParams,
  pdfTextParams,
  videoParams,
} from "./params";

const facts = {
  format: "mp4",
  durationSeconds: 3,
  width: 160,
  height: 96,
  videoCodec: "h264",
  audioCodec: null,
  hasVideo: true,
  hasAudio: false,
};

describe("manifest", () => {
  test("escapes anything outside ASCII so it is a valid header value", () => {
    const encoded = encodeManifest({
      facts: { ...facts, format: "mp4–ü😀" },
      parts: [],
      extra: {},
    });
    expect(encoded).toMatch(/^[ -~]*$/);
    expect(JSON.parse(encoded).facts.format).toBe("mp4–ü😀");
  });
});

describe("query params", () => {
  const query = (search: string) => new URLSearchParams(search);

  test.each([
    ["frameMax=63", videoParams],
    ["peaks=45,45", audioParams],
    ["maxPages=501", pdfTextParams],
    ["page=4", pdfPageParams],
    ["format=webp", pdfPageParams],
  ])("reject %s with bad_request", (search, parse) => {
    const error = Effect.runSync(
      Effect.flip<unknown, JobError, never>(parse(query(search)))
    );
    expect(error.code).toBe("bad_request");
    expect(error.status).toBe(400);
  });
});

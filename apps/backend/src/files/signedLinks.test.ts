import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { signedFileCheck } from "./signedLinks";
import { FILE_SIGNING_TEST_VECTOR } from "../protocol/testVectors";

const {
  secret: SECRET,
  key: KEY,
  exp: EXP,
  digest: VECTOR_DIGEST,
} = FILE_SIGNING_TEST_VECTOR;

describe("files proxy verification", () => {
  const params = {
    key: KEY,
    exp: EXP,
    sig: VECTOR_DIGEST,
    ct: "image/png",
    cd: "inline",
  };

  it.live("accepts a valid unexpired token", () =>
    Effect.gen(function* () {
      const result = yield* signedFileCheck(SECRET, params, 1_699_999_999);
      expect(result).toEqual({ ok: true });
    })
  );

  it.live("rejects expired tokens", () =>
    Effect.gen(function* () {
      const result = yield* signedFileCheck(
        SECRET,
        { ...params, exp: "1700000001" },
        1_700_000_002
      );
      expect(result).toMatchObject({ ok: false, status: 410 });
    })
  );

  it.live("rejects tampered signatures", () =>
    Effect.gen(function* () {
      for (const tampered of [
        { ...params, sig: `${VECTOR_DIGEST.slice(0, -1)}0` },
        { ...params, ct: "text/html" },
        { ...params, cd: "attachment" },
        { ...params, key: "users/other/cards/file/y.png" },
      ]) {
        const result = yield* signedFileCheck(SECRET, tampered, 1_699_999_999);
        expect(result).toMatchObject({ ok: false, status: 403 });
      }
    })
  );

  it.live("rejects missing or malformed parameters", () =>
    Effect.gen(function* () {
      expect(
        yield* signedFileCheck(SECRET, { key: "", exp: EXP, sig: "00" })
      ).toMatchObject({ ok: false, status: 401 });
      expect(
        yield* signedFileCheck(SECRET, { key: KEY, exp: null, sig: "00" })
      ).toMatchObject({ ok: false, status: 401 });
      expect(
        yield* signedFileCheck(SECRET, { key: KEY, exp: EXP, sig: null })
      ).toMatchObject({ ok: false, status: 401 });
      expect(
        yield* signedFileCheck(SECRET, {
          key: KEY,
          exp: "nope",
          sig: "00",
        })
      ).toMatchObject({ ok: false, status: 403 });
      expect(
        yield* signedFileCheck(SECRET, {
          key: KEY,
          exp: "0x10",
          sig: "zz",
        })
      ).toMatchObject({ ok: false, status: 403 });
    })
  );
});

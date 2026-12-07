import { describe, expect, test } from "bun:test";
import { FILE_SIGNING_TEST_VECTOR } from "@teak/files-protocol/test-vectors";
import { verifySignedFileRequest } from "./lib";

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

  test("accepts a valid unexpired token", async () => {
    const result = await verifySignedFileRequest(SECRET, params, 1_699_999_999);
    expect(result).toEqual({ ok: true });
  });

  test("rejects expired tokens", async () => {
    const result = await verifySignedFileRequest(
      SECRET,
      { ...params, exp: "1700000001" },
      1_700_000_002
    );
    expect(result).toMatchObject({ ok: false, status: 410 });
  });

  test("rejects tampered signatures", async () => {
    for (const tampered of [
      { ...params, sig: `${VECTOR_DIGEST.slice(0, -1)}0` },
      { ...params, ct: "text/html" },
      { ...params, cd: "attachment" },
      { ...params, key: "users/other/cards/file/y.png" },
    ]) {
      const result = await verifySignedFileRequest(
        SECRET,
        tampered,
        1_699_999_999
      );
      expect(result).toMatchObject({ ok: false, status: 403 });
    }
  });

  test("rejects missing or malformed parameters", async () => {
    expect(
      await verifySignedFileRequest(SECRET, { key: "", exp: EXP, sig: "00" })
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      await verifySignedFileRequest(SECRET, { key: KEY, exp: null, sig: "00" })
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      await verifySignedFileRequest(SECRET, { key: KEY, exp: EXP, sig: null })
    ).toMatchObject({ ok: false, status: 401 });
    expect(
      await verifySignedFileRequest(SECRET, {
        key: KEY,
        exp: "nope",
        sig: "00",
      })
    ).toMatchObject({ ok: false, status: 403 });
    expect(
      await verifySignedFileRequest(SECRET, {
        key: KEY,
        exp: "0x10",
        sig: "zz",
      })
    ).toMatchObject({ ok: false, status: 403 });
  });
});

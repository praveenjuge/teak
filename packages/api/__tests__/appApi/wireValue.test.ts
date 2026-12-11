import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import {
  documentSize,
  fromWireJson,
  toWireJson,
  WireValueFromJson,
} from "../../src/appApi/wireValue";

// Every kind of value, and the JSON builds older than 1.1.0 read for it,
// written by the hand-coded encoder this replaced.
const EVERY_KIND = {
  z: 1,
  a: [
    null,
    true,
    "é漢😀",
    -0,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    1.5,
    1e300,
  ],
  m: {
    b: BigInt("-9223372036854775808"),
    a: BigInt(42),
    c: new Uint8Array([0, 1, 2, 250, 255]).buffer,
    skip: undefined,
  },
  B: "upper",
  _id: "x",
};
const EVERY_KIND_JSON =
  '{"B":"upper","_id":"x","a":[null,true,"é漢😀",{"$float":"AAAAAAAAAIA="},{"$float":"AAAAAAAA+H8="},{"$float":"AAAAAAAA8H8="},{"$float":"AAAAAAAA8P8="},1.5,1e+300],"m":{"a":{"$integer":"KgAAAAAAAAA="},"b":{"$integer":"AAAAAAAAAIA="},"c":{"$bytes":"AAEC+v8="}},"z":1}';

describe("wire values", () => {
  test("writes object keys sorted and leaves out undefined fields", () => {
    expect(
      JSON.stringify(toWireJson({ b: 1, a: [true, null], c: undefined }))
    ).toBe('{"a":[true,null],"b":1}');
  });

  test("tags what JSON can't hold, and reads it back", () => {
    const value = {
      bytes: new Uint8Array([1, 2, 255]).buffer,
      int: BigInt(-42),
      nan: Number.NaN,
      negativeZero: -0,
      infinity: Number.POSITIVE_INFINITY,
    };
    const json = toWireJson(value);
    expect(json).toEqual({
      bytes: { $bytes: "AQL/" },
      infinity: { $float: "AAAAAAAA8H8=" },
      int: { $integer: "1v////////8=" },
      nan: { $float: "AAAAAAAA+H8=" },
      negativeZero: { $float: "AAAAAAAAAIA=" },
    });
    const back = fromWireJson(json) as Record<string, unknown>;
    expect(back.int).toBe(BigInt(-42));
    expect(Object.is(back.negativeZero, -0)).toBe(true);
    expect(Number.isNaN(back.nan)).toBe(true);
    expect([...new Uint8Array(back.bytes as ArrayBuffer)]).toEqual([1, 2, 255]);
  });

  test("refuses a key that starts with $ or a top-level undefined", () => {
    expect(() => toWireJson({ $id: 1 })).toThrow("reserved");
    expect(() => toWireJson(undefined as never)).toThrow();
  });

  test("counts a new document's ID and creation time", () => {
    expect(documentSize({ a: "x" })).toBe(2 + 1 + 1 + 3 + 38 + 23);
    expect(documentSize({ _id: "id", _creationTime: 1 })).toBe(
      2 + 4 + 4 + 14 + 9
    );
  });

  test("writes every kind of value byte for byte as before", () => {
    expect(JSON.stringify(toWireJson(EVERY_KIND))).toBe(EVERY_KIND_JSON);
    expect(
      JSON.stringify(Schema.encodeSync(WireValueFromJson)(EVERY_KIND))
    ).toBe(EVERY_KIND_JSON);
  });

  test("reads every kind of value back, through the Schema too", () => {
    const json = JSON.parse(EVERY_KIND_JSON);
    for (const read of [
      fromWireJson(json),
      Schema.decodeUnknownSync(WireValueFromJson)(json),
    ]) {
      expect(JSON.stringify(toWireJson(read))).toBe(EVERY_KIND_JSON);
      const { a, m } = read as typeof EVERY_KIND;
      expect(Object.is(a[3], -0)).toBe(true);
      expect(m.b).toBe(BigInt("-9223372036854775808"));
      expect([...new Uint8Array(m.c)]).toEqual([0, 1, 2, 250, 255]);
    }
  });

  test("the Schema refuses what the functions throw on, with the same message", () => {
    const refused = Schema.decodeUnknownExit(WireValueFromJson)({
      $float: "AAAAAAAA+D8=",
    });
    expect(refused._tag).toBe("Failure");
    expect(String(refused)).toContain(
      "Float 1.5 should be encoded as a number"
    );
    expect(() => fromWireJson({ $float: "AAAAAAAA+D8=" })).toThrow(
      "Float 1.5 should be encoded as a number"
    );
    expect(() => fromWireJson({ $integer: "AAAA" })).toThrow(
      "Received 3 bytes, expected 8 for $integer"
    );
  });
});

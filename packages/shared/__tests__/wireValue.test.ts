import { describe, expect, test } from "bun:test";
import { documentSize, fromWireJson, toWireJson } from "../wireValue";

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
});

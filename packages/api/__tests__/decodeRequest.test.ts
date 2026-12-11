import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { decodeRequest } from "../src/issues";

// How `decodeRequest` words a refusal: a filter's own message first, then
// the `refusal` of the field (or body) it is under, then `path: message`;
// and how `bodyReading` reads the body before judging it.

const Body = Schema.Struct({
  name: Schema.String.check(
    Schema.makeFilter((name) => (name.trim() ? undefined : "Name is blank"))
  ).annotate({ refusal: "`name` must be text" }),
  size: Schema.optionalKey(
    Schema.Finite.annotate({ bodyReading: { null: "absent" } })
  ),
  kind: Schema.optionalKey(
    Schema.Literals(["a", "b"]).annotate({
      refusal: "`kind` must be a or b",
      bodyReading: { trim: true },
    })
  ),
  items: Schema.optionalKey(
    Schema.Array(Schema.String)
      .annotate({ refusal: "`items` must be a list" })
      .check(Schema.isMaxLength(1, { message: "One item at most" }))
  ),
}).annotate({
  refusal: "Send an object",
  bodyReading: { excess: "ignore" },
});

const decode = (value: unknown) =>
  decodeRequest(Body as Schema.Decoder<unknown>, value);

describe("decodeRequest", () => {
  test("a body that isn't an object gets the body's refusal", () => {
    expect(decode([])).toEqual({ error: "Send an object" });
  });

  test("a field's refusal covers a missing or mistyped value", () => {
    expect(decode({})).toEqual({ error: "`name` must be text" });
    expect(decode({ name: 5 })).toEqual({ error: "`name` must be text" });
    expect(decode({ name: "x", items: 5 })).toEqual({
      error: "`items` must be a list",
    });
  });

  test("a filter that names its problem wins over the field's refusal", () => {
    expect(decode({ name: " " })).toEqual({ error: "Name is blank" });
    expect(decode({ name: "x", items: ["a", "b"] })).toEqual({
      error: "One item at most",
    });
  });

  test("a field without a refusal answers path: message", () => {
    expect(decode({ name: "x", size: "big" })).toEqual({
      error: "`size`: Expected number",
    });
  });

  test("bodyReading drops unknown keys, reads null as absent and trims", () => {
    expect(decode({ name: "x", size: null, kind: " a ", extra: 1 })).toEqual({
      value: { name: "x", kind: "a" },
    });
  });

  test("without bodyReading an unknown key is refused", () => {
    expect(
      decodeRequest(
        Schema.Struct({ name: Schema.String }) as Schema.Decoder<unknown>,
        { name: "x", extra: 1 }
      )
    ).toEqual({ error: "`extra`: Unrecognized key" });
  });
});

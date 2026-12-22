import { expect, test } from "bun:test";
import { lastResult } from "../lastResult";

test("the same arguments give the same object, and new ones a new one", () => {
  const pair = lastResult((id: string, open: boolean) => ({ id, open }));
  const first = pair("a", true);
  expect(pair("a", true)).toBe(first);
  expect(pair("a", false)).toEqual({ id: "a", open: false });
  expect(pair("a", true)).not.toBe(first);
});

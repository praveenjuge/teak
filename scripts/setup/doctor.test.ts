import { describe, expect, test } from "bun:test";
import { findMissingKeys } from "./doctor.ts";

describe("findMissingKeys", () => {
  test("reports keys absent from dotenv content", () => {
    const content = "# comment\nVITE_PUBLIC_API_URL=http://x\n";
    expect(
      findMissingKeys(content, [
        "VITE_PUBLIC_API_URL",
        "VITE_PUBLIC_WORKOS_REDIRECT_URI",
      ])
    ).toEqual(["VITE_PUBLIC_WORKOS_REDIRECT_URI"]);
  });

  test("flags empty and quoted-empty values as missing", () => {
    const content = "A=\nB=''\nC=\"value\"\n";
    expect(findMissingKeys(content, ["A", "B", "C"])).toEqual(["A", "B"]);
  });
});

import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { editedLinkUrl } = await import("../EditLinkDialog");

describe("editedLinkUrl", () => {
  test("keeps http and https links, trimmed, and refuses the rest", () => {
    expect(editedLinkUrl("  https://example.com/x  ")).toBe(
      "https://example.com/x"
    );
    expect(editedLinkUrl("http://example.com")).toBe("http://example.com");
    for (const value of ["", "example.com", "javascript:alert(1)", "ftp://a"]) {
      expect(editedLinkUrl(value)).toBeNull();
    }
  });
});

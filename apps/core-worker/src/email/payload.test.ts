import { describe, expect, test } from "bun:test";
import {
  INBOUND_EMAIL_FIELD_MAX_CHARS,
  INBOUND_EMAIL_MAX_REQUEST_BYTES,
} from "@teak/shared/files/inboundEmail";
import {
  buildPayload,
  cutJsonUtf8,
  DEFAULT_MAX_BODY_BYTES,
  maxBodyBytes,
} from "./payload";

describe("cutJsonUtf8", () => {
  test("never splits a character", () => {
    // "é" is 2 bytes, "日" 3, "😀" 4.
    expect(cutJsonUtf8("aé", 2)).toBe("a");
    expect(cutJsonUtf8("日本", 5)).toBe("日");
    expect(cutJsonUtf8("😀😀", 7)).toBe("😀");
    const cut = cutJsonUtf8("x".repeat(10) + "日".repeat(1000), 1024);
    expect(new TextEncoder().encode(cut).byteLength).toBeLessThanOrEqual(1024);
    expect(cut.endsWith("日")).toBe(true);
  });

  test("sizes the text as JSON, so escaped characters count twice or more", () => {
    // A quote encodes as 2 bytes, a control character as 6.
    expect(cutJsonUtf8('a"b', 3)).toBe('a"');
    expect(cutJsonUtf8("\u0001\u0001", 7)).toBe("\u0001");
    const quotes = cutJsonUtf8('"'.repeat(1024 * 1024), 1024 * 1024);
    expect(quotes.length).toBe(512 * 1024);
  });
});

describe("maxBodyBytes", () => {
  test.each([
    [undefined, DEFAULT_MAX_BODY_BYTES],
    ["2048", 2048],
  ])("reads %p as %i", (configured, bytes) => {
    expect(maxBodyBytes(configured)).toBe(bytes);
  });

  test("a setting too large for the backend's request limit still sends a request it accepts", () => {
    const attachments = Array.from({ length: 50 }, (_, index) => ({
      content: new Uint8Array([1]),
      fileName: `${"n".repeat(200)}.pdf`,
      index,
      mimeType: "application/pdf",
      size: 1,
    }));
    const payload = buildPayload(
      {
        date: "d".repeat(INBOUND_EMAIL_FIELD_MAX_CHARS),
        html: "\u0001".repeat(2 * 1024 * 1024),
        messageId: "m".repeat(INBOUND_EMAIL_FIELD_MAX_CHARS),
        subject: "\u0001".repeat(INBOUND_EMAIL_FIELD_MAX_CHARS),
        text: "\u0001".repeat(2 * 1024 * 1024),
      },
      "ada.example@gmail.com",
      attachments,
      maxBodyBytes(String(8 * 1024 * 1024))
    );
    const body = new TextEncoder().encode(JSON.stringify(payload));
    expect(body.byteLength).toBeLessThanOrEqual(
      INBOUND_EMAIL_MAX_REQUEST_BYTES
    );
  });
});

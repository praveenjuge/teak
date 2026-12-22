import { afterEach, describe, expect, test } from "bun:test";
import { parseWebUrl } from "./webUrl";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("parseWebUrl", () => {
  test.each([
    "https://files.teakvault.com/a.png",
    "http://localhost:3000/a.png",
    "http://127.0.0.1/a.png",
    "http://[::1]:8787/a.png",
  ])("accepts %s", (value) => {
    expect(parseWebUrl(value)?.href).toBe(new URL(value).href);
  });

  test.each([
    "http://files.teakvault.com/a.png",
    "http://10.0.0.1/a.png",
    "file:///etc/hosts",
    "ftp://example.com/a.png",
    "not a url",
  ])("refuses %s", (value) => {
    expect(parseWebUrl(value)).toBeNull();
  });
});

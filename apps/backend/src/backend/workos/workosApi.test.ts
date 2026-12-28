import { afterEach, describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  checkWorkosApiBase,
  isWorkosProductionApi,
  workosIssuer,
} from "./workosApi";

const originalBase = process.env.WORKOS_API_BASE_URL;
const originalKey = process.env.WORKOS_API_KEY;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalBase === undefined) {
    delete process.env.WORKOS_API_BASE_URL;
  } else {
    process.env.WORKOS_API_BASE_URL = originalBase;
  }
  if (originalKey === undefined) {
    delete process.env.WORKOS_API_KEY;
  } else {
    process.env.WORKOS_API_KEY = originalKey;
  }
  globalThis.fetch = originalFetch;
});

describe("WorkOS API base", () => {
  test("defaults to the production API", () => {
    expect(Result.getOrThrow(checkWorkosApiBase(undefined)).href).toBe(
      "https://api.workos.com/"
    );
    expect(
      Result.getOrThrow(checkWorkosApiBase("https://api.workos.com")).href
    ).toBe("https://api.workos.com/");
    expect(
      isWorkosProductionApi(Result.getOrThrow(checkWorkosApiBase(undefined)))
    ).toBe(true);
  });

  test.each([
    "http://localhost:4100",
    "http://127.0.0.1:4100",
    "http://[::1]:4100",
    "https://localhost:8443",
  ])("accepts the loopback emulator at %s", (value: string) => {
    const base = Result.getOrThrow(checkWorkosApiBase(value));
    expect(base.origin).toBe(new URL(value).origin);
    expect(isWorkosProductionApi(base)).toBe(false);
  });

  test.each([
    "http://api.workos.com",
    "https://evil.example",
    "http://emulator.internal:4100",
    "http://10.0.0.5:4100",
    "http://localhost:4100/user_management",
    "http://localhost:4100/?next=x",
    "http://user:secret@localhost:4100",
    "ftp://localhost:4100",
    "not a url",
  ])("refuses %s", (value: string) => {
    expect(() => Result.getOrThrow(checkWorkosApiBase(value))).toThrow(
      "WORKOS_API_BASE_URL"
    );
  });

  test("keeps the production issuer whatever the API base", () => {
    process.env.WORKOS_API_BASE_URL = "http://localhost:4100";
    expect(workosIssuer("client_123")).toBe(
      "https://api.workos.com/user_management/client_123"
    );
  });
});

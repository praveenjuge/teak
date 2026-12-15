import { describe, expect, test } from "bun:test";
import { sessionHintHeaders } from "@/server/session";

const written = (origin: string, hinted: boolean, signedIn: boolean) =>
  sessionHintHeaders(hinted ? "1" : undefined, origin, signedIn);

describe("session hint cookie", () => {
  test("production shares it with teakvault.com over HTTPS only", () => {
    expect(written("https://app.teakvault.com", false, true)).toEqual([
      "teak_session_hint=1; Path=/; Max-Age=2592000; Domain=teakvault.com; SameSite=Lax; Secure",
    ]);
  });
  test("clears it on the same domain it was set on", () => {
    expect(written("https://app.teakvault.com", true, false)).toEqual([
      "teak_session_hint=; Path=/; Max-Age=0; SameSite=Lax; Secure",
      "teak_session_hint=; Path=/; Max-Age=0; Domain=teakvault.com; SameSite=Lax; Secure",
    ]);
  });
  test("on teakvault.com, clears the copy app.teakvault.com shared too", () => {
    expect(written("https://teakvault.com", true, false)).toEqual([
      "teak_session_hint=; Path=/; Max-Age=0; SameSite=Lax; Secure",
      "teak_session_hint=; Path=/; Max-Age=0; Domain=teakvault.com; SameSite=Lax; Secure",
    ]);
  });
  test("local hosts clear the one host-only copy", () => {
    expect(written("http://localhost:3000", true, false)).toEqual([
      "teak_session_hint=; Path=/; Max-Age=0; SameSite=Lax",
    ]);
    expect(written("http://127.0.0.1:3000", true, false)).toEqual([
      "teak_session_hint=; Path=/; Max-Age=0; SameSite=Lax",
    ]);
  });
  test("leaves a hint that already matches the session alone", () => {
    expect(written("https://app.teakvault.com", true, true)).toEqual([]);
    expect(written("https://app.teakvault.com", false, false)).toEqual([]);
  });
});

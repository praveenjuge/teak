import { afterAll, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

const keys = [
  "WORKOS_CLIENT_ID",
  "WORKOS_COOKIE_PASSWORD",
  "VITE_PUBLIC_WORKOS_REDIRECT_URI",
];
const originalEnvironment = Object.fromEntries(
  keys.map((key) => [key, process.env[key]])
);
process.env.WORKOS_CLIENT_ID = "client_web123";
process.env.WORKOS_COOKIE_PASSWORD = "short";
process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI =
  "http://localhost:3142/app/callback";
const { signInGuard } = await import("../server/session");

it.live("fails closed when sign-in is not configured", () =>
  Effect.gen(function* () {
    const response = yield* signInGuard(
      new Request("http://localhost:3142/settings")
    );
    expect(response?.status).toBe(503);
    expect(response?.headers.get("location")).toBeNull();
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(yield* Effect.promise(async () => response?.text())).toContain(
      "Sign-in is temporarily unavailable"
    );
  })
);

it.effect("pages that answer without a session still work", () =>
  Effect.gen(function* () {
    const guarded = yield* signInGuard(
      new Request("http://localhost:3142/app/share")
    );
    expect(guarded).toBeNull();
  })
);

afterAll(() => {
  for (const key of keys) {
    const value = originalEnvironment[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

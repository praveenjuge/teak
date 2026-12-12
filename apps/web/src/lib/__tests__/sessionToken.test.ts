import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

GlobalRegistrator.register();
const { fetchSessionToken: sessionToken, newerSessionToken } = await import(
  "@/lib/session-token"
);

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const fetchSessionToken = (load: () => Promise<string | undefined>) =>
  Effect.runPromise(sessionToken(load));
const offline = () => new TypeError("Failed to fetch");
const refused = () => new Error("Failed to refresh access token");

const failingOnce = (error: () => Error, afterFailure?: () => void) => {
  let calls = 0;
  return () => {
    calls += 1;
    if (calls === 1) {
      afterFailure?.();
      return Promise.reject(error());
    }
    return Promise.resolve("fresh-token");
  };
};

const backOnline = () =>
  setTimeout(() => window.dispatchEvent(new Event("online")), 0);

const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`still waiting after ${ms}ms`)), ms)
    ),
  ]);

test("retries as soon as the browser is back online", async () => {
  const load = failingOnce(offline, backOnline);

  expect(await within(fetchSessionToken(load), 500)).toBe("fresh-token");
});

test("keeps retrying when the browser never reports the connection dropping", async () => {
  expect(await fetchSessionToken(failingOnce(offline))).toBe("fresh-token");
});

test("rides out a refresh the server fails once", async () => {
  const load = failingOnce(refused, backOnline);

  expect(await within(fetchSessionToken(load), 500)).toBe("fresh-token");
});

test("reports the session gone when the server keeps refusing the refresh", async () => {
  const load = () => {
    backOnline();
    return Promise.reject(refused());
  };

  expect(await within(fetchSessionToken(load), 500)).toBeNull();
});

test("hands the app API the token AuthKit already renewed without refreshing", async () => {
  let refreshes = 0;
  const token = await newerSessionToken(
    "held-token",
    () => Promise.resolve("renewed-token"),
    () => {
      refreshes += 1;
      return Promise.resolve("refreshed-token");
    }
  );

  expect(token).toBe("renewed-token");
  expect(refreshes).toBe(0);
});

test("refreshes when AuthKit still has the token the app API holds", async () => {
  const token = await newerSessionToken(
    "held-token",
    () => Promise.resolve("held-token"),
    () => Promise.resolve("refreshed-token")
  );

  expect(token).toBe("refreshed-token");
});

test("offline retries stop growing at 30 seconds and stop entirely on interruption", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      let attempts = 0;
      const load = () => {
        attempts += 1;
        return Promise.reject(offline());
      };
      const fiber = yield* Effect.forkChild(sessionToken(load));
      yield* TestClock.adjust("31 seconds");
      expect(attempts).toBe(6);
      yield* TestClock.adjust("29 seconds");
      expect(attempts).toBe(6);
      yield* TestClock.adjust("1 second");
      expect(attempts).toBe(7);
      yield* Fiber.interrupt(fiber);
      window.dispatchEvent(new Event("online"));
      yield* TestClock.adjust("2 minutes");
      expect(attempts).toBe(7);
    }).pipe(Effect.provide(TestClock.layer()))
  ));

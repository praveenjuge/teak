import { afterAll, afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, TestClock } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

GlobalRegistrator.register({ url: "http://localhost:3000/" });
const { keepSession, persistently } = await import("@/lib/accessToken");
const { appAccessToken, renewAppSession, setAppApiTokenSource } = await import(
  "@/lib/appApi"
);
const { sessionAtom } = await import("@/lib/sessionAtom");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setAppApiTokenSource(null);
});
afterAll(() =>
  Effect.runPromise(Effect.promise(() => GlobalRegistrator.unregister()))
);

const failure = (reason: "offline" | "refused") =>
  ({ _tag: "NoToken", reason }) as never;
const asking = (load: () => Promise<string>) =>
  persistently(Effect.tryPromise({ try: load, catch: (e) => e as never }));
const offline = () => failure("offline");
const refused = () => failure("refused");

const failingOnce = (error: () => never, afterFailure?: () => void) => {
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

/** What `load` ends up giving, which may not take the browser's own waits. */
const fetchSessionToken = (load: () => Promise<string>) =>
  Effect.timeout(asking(load), 500);

it.live("retries as soon as the browser is back online", () =>
  Effect.gen(function* () {
    const load = failingOnce(offline, backOnline);

    expect(yield* fetchSessionToken(load)).toBe("fresh-token");
  })
);

it.live(
  "keeps retrying when the browser never reports the connection dropping",
  () =>
    Effect.gen(function* () {
      expect(yield* asking(failingOnce(offline))).toBe("fresh-token");
    })
);

it.live("rides out a refresh the server fails once", () =>
  Effect.gen(function* () {
    const load = failingOnce(refused, backOnline);

    expect(yield* fetchSessionToken(load)).toBe("fresh-token");
  })
);

it.live(
  "reports the session gone when the server keeps refusing the refresh",
  () =>
    Effect.gen(function* () {
      const load = () => {
        backOnline();
        return Promise.reject(refused());
      };

      expect(yield* fetchSessionToken(load)).toBeNull();
    })
);

it.effect(
  "offline retries stop growing at 30 seconds and stop entirely on interruption",
  () =>
    Effect.gen(function* () {
      let attempts = 0;
      const load = () => {
        attempts += 1;
        return Promise.reject(offline());
      };
      const fiber = yield* Effect.forkChild(asking(load));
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
    })
);

// WorkOS's tokens as the page reads them: only the claims matter here.
const START = Date.parse("2026-12-22T00:00:00Z");
const tokenAt = (name: string, issued: number, lifetime = 300) =>
  `${name}.${Buffer.from(
    JSON.stringify({ iat: issued, exp: issued + lifetime })
  ).toString("base64url")}.signature`;
const startSeconds = START / 1000;
const pageToken = tokenAt("page", startSeconds);

type Answer = () => Response | Promise<Response>;

/** Runs `use` with a page's session kept, on a clock the test moves. */
const withPage = (
  answers: Answer[],
  use: (page: {
    asked: () => number;
    session: () => { failed: boolean; phase: string };
  }) => Effect.Effect<void>,
  token = pageToken
) =>
  Effect.gen(function* () {
    let asked = 0;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      expect(new URL(String(input), "http://localhost").pathname).toBe(
        "/app/session/token"
      );
      expect(init?.method).toBe("POST");
      const answer = answers[Math.min(asked, answers.length - 1)];
      asked += 1;
      return Promise.resolve().then(answer);
    }) as typeof fetch;
    yield* TestClock.setTime(START);
    const registry = AtomRegistry.make();
    yield* keepSession({
      pageToken: token,
      sessionId: "session_A",
      userId: "user_A",
    }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry));
    yield* settled;
    yield* use({
      asked: () => asked,
      session: () => registry.get(sessionAtom),
    });
  });

/**
 * Lets fetch's promises and forked fibers run; the test clock doesn't move
 * for them. Several short waits, as on a busy machine one can end before a
 * fiber that was forked ahead of it has started.
 */
const settled = Effect.promise(
  () => new Promise<void>((resolve) => setTimeout(resolve, 2))
).pipe(Effect.repeat({ times: 3 }));
const after = (duration: `${number} seconds`) =>
  Effect.andThen(TestClock.adjust(duration), settled);
const gives = (token: string | null) => () => Response.json({ token });

it.effect("the page's own token serves until shortly before it ends", () =>
  withPage(
    [gives(tokenAt("second", startSeconds + 270))],
    ({ asked, session }) =>
      Effect.gen(function* () {
        expect(session()).toMatchObject({ failed: false, phase: "ready" });
        expect(yield* appAccessToken).toBe(pageToken);
        yield* after("260 seconds");
        expect(asked()).toBe(0);
        yield* after("11 seconds");
        expect(asked()).toBe(1);
        expect(yield* appAccessToken).toStartWith("second.");
        // And the next one is renewed in its turn.
        yield* after("271 seconds");
        expect(asked()).toBe(2);
      })
  )
);

it.effect(
  "a token the backend refuses is renewed once for everyone who asks",
  () =>
    withPage([gives(tokenAt("second", startSeconds))], ({ asked }) =>
      Effect.gen(function* () {
        yield* Effect.all([renewAppSession, renewAppSession, renewAppSession], {
          concurrency: "unbounded",
        });
        expect(asked()).toBe(1);
        expect(yield* appAccessToken).toStartWith("second.");
      })
    )
);

it.effect("a device whose clock is ahead doesn't renew on every read", () => {
  const issued = startSeconds - 600;
  return withPage(
    [gives(tokenAt("second", issued))],
    ({ asked }) =>
      Effect.gen(function* () {
        yield* appAccessToken;
        yield* appAccessToken;
        yield* appAccessToken;
        expect(asked()).toBe(1);
        yield* after("200 seconds");
        yield* appAccessToken;
        expect(asked()).toBe(1);
      }),
    tokenAt("page", issued)
  );
});

it.effect("a session over elsewhere reads as ended", () =>
  withPage([gives(null)], ({ session }) =>
    Effect.gen(function* () {
      yield* renewAppSession;
      expect(session()).toMatchObject({ failed: false, phase: "ended" });
      expect(yield* appAccessToken).toBeNull();
    })
  )
);

it.effect(
  "a renewal that fails while the page is open keeps it open and tries again",
  () =>
    withPage(
      [
        () => Promise.reject(new TypeError("Failed to fetch")),
        gives(tokenAt("second", startSeconds + 600)),
      ],
      ({ asked, session }) =>
        Effect.gen(function* () {
          yield* after("271 seconds");
          expect(asked()).toBe(1);
          expect(session()).toMatchObject({ failed: true, phase: "ready" });
          window.dispatchEvent(new Event("online"));
          yield* settled;
          expect(asked()).toBe(2);
          expect(session()).toMatchObject({ failed: false, phase: "ready" });
        })
    )
);

it.effect("a renewal that never answers gives up after 8 seconds", () =>
  withPage(
    [
      () => new Promise<Response>(() => undefined),
      gives(tokenAt("second", startSeconds)),
    ],
    ({ asked, session }) =>
      Effect.gen(function* () {
        const renewing = yield* Effect.forkChild(renewAppSession);
        yield* settled;
        yield* after("8 seconds");
        expect(session().failed).toBe(true);
        yield* after("1 seconds");
        yield* Fiber.join(renewing);
        expect(asked()).toBe(2);
        expect(yield* appAccessToken).toStartWith("second.");
      })
  )
);

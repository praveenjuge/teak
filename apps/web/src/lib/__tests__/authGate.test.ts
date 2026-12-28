import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import type { Page } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000/cards?view=grid" });

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { accountQueries } = await import("@/lib/queries/account");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { setAppApiTokenSource } = await import("@/lib/appApi");
const { sessionAtom } = await import("@/lib/sessionAtom");
const { AuthNotice } = await import("@/components/providers/AuthNotice");
const { authGateAtom, runAuthGate } = await import("../authGate");

const gate = runAuthGate("user_A");

const WORDS = { loading: "App frame", open: "Vault open" } as const;

const AuthGate = UiAtom.share(authGateAtom, { name: "AuthGate" });

/** Shows what the app does for each state of the gate (`app/App.ts`). */
const Gate = Html.component({
  name: "Gate",
  model: Schema.Null,
  message: Schema.Never,
  reads: { gate: AuthGate },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { state } = h.reads.gate;
    return h.div.children(
      state === "loading" || state === "open"
        ? WORDS[state]
        : AuthNotice(h, { key: "notice", props: {} })
    );
  },
});

const profile = { id: "teak_A", email: "a@example.test" };
// `GET /v1/me` as the backend answers it.
const me = (value: typeof profile) => ({ data: value });
let root: Page | undefined;
let container: HTMLDivElement;
let transport: Awaited<ReturnType<typeof createAppTransport>>;

// `lib/accessToken.ts` keeps this up to date in the app.
const setSession = (
  session: Partial<{ failed: boolean; phase: "checking" | "ready" | "ended" }>
) =>
  transport.client.registry.update(sessionAtom, (current) => ({
    ...current,
    ...session,
  }));
const answerAuth = (accepted: boolean) =>
  setSession({ phase: accepted ? "ready" : "ended" });

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      container.remove();
      setAppApiTokenSource(null);
      transport.client.clear();
    })
  )
);
afterAll(() =>
  Effect.runPromise(Effect.promise(() => GlobalRegistrator.unregister()))
);

const serverProfile = (value: unknown) => {
  transport.client.setQueryData(
    accountQueries.me().queryKey,
    (value === null ? null : me(value as typeof profile)) as never
  );
};

// Until the first session token arrives the app API is still signing in.
const mount = Effect.fnUntraced(function* (
  phase: "checking" | "ready" | "ended" = "ready"
) {
  transport.client.registry.set(sessionAtom, {
    failed: false,
    phase,
    sessionId: "session_A",
    userId: "user_A",
  });
  container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() => {
    root?.run(gate);
    root?.show(draw(Gate, {}));
  });
  yield* act(transport.settle);
});

const ensureCalls = () =>
  transport.calls.filter((call) => call.path === "bootstrapAccount");
const text = () => container.textContent ?? "";
const button = (name: string) => {
  const match = [...container.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === name
  );
  if (!match) {
    throw new Error(`Missing ${name} button`);
  }
  return match;
};

it.live(
  "shows the app frame, not the vault, until the backend accepts the session",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      yield* mount("checking");
      expect(text()).toBe("App frame");

      yield* act(() => answerAuth(true));
      yield* act(() => transport.reply("getMe", me(profile)));
      expect(text()).toBe("Vault open");
    })
);

it.live(
  "opens the vault from the server's profile while the backend checks the session",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      serverProfile(profile);
      yield* mount("checking");
      expect(text()).toBe("Vault open");

      yield* act(() => answerAuth(true));
      yield* act(() => transport.reply("getMe", me(profile)));
      expect(text()).toBe("Vault open");
      expect(ensureCalls()).toHaveLength(0);
    })
);

const firePendingTimeouts = Effect.fnUntraced(function* (
  schedule: Effect.Effect<void>
) {
  const pending: (() => void)[] = [];
  const setTimeoutSpy = spyOn(window, "setTimeout").mockImplementation(((
    callback: () => void
  ) => {
    pending.push(callback);
    return pending.length;
  }) as never);
  yield* schedule.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        setTimeoutSpy.mockRestore();
      })
    )
  );
  yield* act(() => {
    for (const callback of pending) {
      callback();
    }
  });
});

it.live(
  "keeps the vault it opened early when the backend is slow to accept the session",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      serverProfile(profile);
      yield* firePendingTimeouts(mount("checking"));

      expect(text()).toBe("Vault open");
    })
);

it.live(
  "gives up on a session the backend never checks when nothing opened early",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      yield* firePendingTimeouts(mount("checking"));

      expect(text()).toContain("We couldn't check your session.");
      expect(text()).not.toContain("Vault open");
    })
);

it.live(
  "waits for a cold backend that answers the session check after 10 s",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      const timers: { callback: () => void; delay: number }[] = [];
      const setTimeoutSpy = spyOn(window, "setTimeout").mockImplementation(((
        callback: () => void,
        delay = 0
      ) => {
        timers.push({ callback, delay });
        return timers.length;
      }) as never);
      yield* mount("checking").pipe(
        Effect.ensuring(
          Effect.sync(() => {
            setTimeoutSpy.mockRestore();
          })
        )
      );
      yield* act(() => {
        for (const { callback, delay } of timers) {
          if (delay <= 12_000) {
            callback();
          }
        }
      });
      expect(text()).not.toContain("We couldn't check your session.");

      yield* act(() => answerAuth(true));
      yield* act(() => transport.reply("getMe", me(profile)));
      expect(text()).toBe("Vault open");
    })
);

it.live(
  "bootstraps after the backend accepts the session when the server found no owner",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      serverProfile(null);
      transport.onCall((call) => {
        if (call.path !== "bootstrapAccount") {
          return null;
        }
        return Effect.as(transport.reply("getMe", me(profile)), {
          status: "ok",
          teakUserId: profile.id,
        });
      });
      yield* mount("checking");
      expect(text()).toBe("App frame");
      expect(ensureCalls()).toHaveLength(0);

      // eslint-disable-next-line unicorn/no-document-cookie -- the AuthKit callback leaves this cookie, which the boundary reads
      document.cookie = "teak_auth_method=GoogleOAuth";
      yield* act(() => answerAuth(true));
      yield* act(transport.settle);
      expect(ensureCalls().map((call) => call.args)).toEqual([
        { body: { authMethod: "GoogleOAuth", platform: "web" } },
      ]);
      expect(text()).toBe("Vault open");
      // eslint-disable-next-line unicorn/no-document-cookie -- clears the cookie the test set
      document.cookie = "teak_auth_method=; Max-Age=0";
    })
);

it.live(
  "asks to sign in again when the backend rejects a session the server opened",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      serverProfile(profile);
      yield* mount("checking");
      expect(text()).toBe("Vault open");

      yield* act(() => answerAuth(false));
      expect(text()).toContain("Please sign in again.");
      expect(text()).not.toContain("Vault open");
    })
);

it.live("sends a vault the server opened for another owner to sign-in", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    serverProfile(profile);
    yield* mount("checking");
    yield* act(() => answerAuth(true));

    yield* act(() =>
      transport.reply("getMe", me({ ...profile, id: "teak_B" }))
    );

    expect(text()).toContain("Your session changed. Please sign in again.");
    expect(text()).not.toContain("Vault open");
  })
);

// Opening a linked owner's vault, and bootstrapping a new one once, are
// end-to-end specs (e2e: every web spec, and sign-in-entry's
// "a new person's first visit makes their vault, once").

test.each([
  ["verify_email", "Verify your email to open Teak."],
  ["frozen", "Signups are paused. Your account hasn't been created."],
  [
    "quarantined",
    "Your account isn't ready yet. Try again or contact support.",
  ],
] as const)(
  "keeps the vault closed when ensureUser reports %s",
  (status, message) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          transport = yield* Effect.promise(() => createAppTransport());
          transport.seed("getMe", null);
          transport.onCall(() =>
            status === "quarantined"
              ? { status, reason: "invalid_profile" }
              : { status }
          );
          yield* mount();

          expect(text()).toContain(message);
          expect(text()).not.toContain("Vault open");
          expect(ensureCalls()).toHaveLength(1);

          yield* act(() => button("Try again").click());
          expect(ensureCalls()).toHaveLength(2);
        })
      )
    )
);

it.live("runs ensureUser once and never waits on a pending profile", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    transport.seed("getMe", null);
    transport.onCall(() => ({
      status: "quarantined",
      reason: "profile_pending",
    }));
    yield* mount();

    expect(ensureCalls()).toHaveLength(1);
    expect(text()).toContain(
      "Your account isn't ready yet. Try again or contact support."
    );
  })
);

it.live("runs ensureUser again from Try again after it fails", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    transport.seed("getMe", null);
    let attempts = 0;
    transport.onCall((call) => {
      if (call.path !== "bootstrapAccount") {
        return null;
      }
      attempts += 1;
      if (attempts === 1) {
        return Effect.fail(new Error("Backend unavailable"));
      }
      return Effect.as(transport.reply("getMe", me(profile)), {
        status: "ok",
        teakUserId: profile.id,
      });
    });
    setAppApiTokenSource(() => Effect.succeed("token"));
    yield* mount();
    yield* act(() => undefined);
    expect(text()).toContain("We couldn't check your session.");

    yield* act(() => button("Try again").click());

    expect(ensureCalls()).toHaveLength(2);
    expect(text()).toContain("Vault open");
  })
);

it.live("asks to sign in again when the open vault's owner disappears", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    transport.seed("getMe", me(profile));
    yield* mount();
    expect(text()).toContain("Vault open");

    yield* act(() => transport.reply("getMe", null));

    expect(text()).toContain("Your session changed. Please sign in again.");
    expect(text()).not.toContain("Vault open");
    expect(ensureCalls()).toHaveLength(0);
    const replace = spyOn(window.location, "replace").mockImplementation(
      () => undefined
    );
    yield* act(() => button("Sign in").click());
    expect(replace).toHaveBeenCalledWith("/app/sign-in?renew=1");
    replace.mockRestore();
  })
);

it.live("sends a vault whose owner changed to sign-in", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    transport.seed("getMe", me(profile));
    yield* mount();

    yield* act(() =>
      transport.reply("getMe", me({ ...profile, id: "teak_B" }))
    );

    expect(text()).toContain("Your session changed. Please sign in again.");
    expect(text()).not.toContain("Vault open");
  })
);

it.live(
  "sends a session the backend rejects to sign-in with its current page",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      yield* mount("ended");

      expect(text()).toContain("Please sign in again.");
      expect(transport.requests).toHaveLength(0);
      const replace = spyOn(window.location, "replace").mockImplementation(
        () => undefined
      );
      yield* act(() => button("Sign in").click());
      expect(replace).toHaveBeenCalledWith(
        "/app/sign-in?renew=1&next=%2Fcards%3Fview%3Dgrid"
      );
      replace.mockRestore();
    })
);

it.live(
  "keeps the vault open when a token refresh fails on a dropped connection",
  () =>
    Effect.gen(function* () {
      transport = yield* Effect.promise(() => createAppTransport());
      transport.seed("getMe", me(profile));
      yield* mount();
      expect(text()).toContain("Vault open");

      yield* act(() => setSession({ failed: true }));

      expect(text()).toContain("Vault open");
      expect(text()).not.toContain("We couldn't check your session.");
    })
);

it.live("a library open before its token stays open without one", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    transport.seed("getMe", me(profile));
    yield* mount("checking");
    yield* act(() => setSession({ failed: true }));

    expect(text()).toContain("Vault open");
  })
);

it.live("offers a retry when no token arrives before the vault opens", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    yield* mount("checking");
    yield* act(() => setSession({ failed: true }));

    expect(text()).toContain(
      "We couldn't check your session. Please try again."
    );
    expect(text()).not.toContain("Vault open");
  })
);

it.live("opens the vault once Try again gets a new token", () =>
  Effect.gen(function* () {
    transport = yield* Effect.promise(() => createAppTransport());
    yield* mount("checking");
    // As `lib/accessToken.ts` does: the first try gets none, the second one.
    let tries = 0;
    setAppApiTokenSource(({ forceRefresh }) =>
      Effect.sync(() => {
        tries += forceRefresh ? 1 : 0;
        setSession(
          tries < 2 ? { failed: true } : { failed: false, phase: "ready" }
        );
        return tries < 2 ? null : "token";
      })
    );
    yield* act(() => setSession({ failed: true }));
    yield* act(() => button("Try again").click());
    expect(text()).toContain("We couldn't check your session.");

    yield* act(() => button("Try again").click());
    expect(tries).toBe(2);
    yield* act(() => transport.reply("getMe", me(profile)));
    expect(text()).toContain("Vault open");
  })
);

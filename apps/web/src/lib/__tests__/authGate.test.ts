import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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

afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  container.remove();
  setAppApiTokenSource(null);
  transport.client.clear();
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const serverProfile = (value: unknown) => {
  transport.client.setQueryData(
    accountQueries.me().queryKey,
    (value === null ? null : me(value as typeof profile)) as never
  );
};

// Until the first session token arrives the app API is still signing in.
async function mount(phase: "checking" | "ready" | "ended" = "ready") {
  transport.client.registry.set(sessionAtom, {
    failed: false,
    phase,
    sessionId: "session_A",
    userId: "user_A",
  });
  container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(() => {
    root?.run(gate);
    root?.show(draw(Gate, {}));
  });
  await act(transport.settle);
}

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

test("shows the app frame, not the vault, until the backend accepts the session", async () => {
  transport = await createAppTransport();
  await mount("checking");
  expect(text()).toBe("App frame");

  await act(() => answerAuth(true));
  await act(() => transport.reply("getMe", me(profile)));
  expect(text()).toBe("Vault open");
});

test("opens the vault from the server's profile while the backend checks the session", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount("checking");
  expect(text()).toBe("Vault open");

  await act(() => answerAuth(true));
  await act(() => transport.reply("getMe", me(profile)));
  expect(text()).toBe("Vault open");
  expect(ensureCalls()).toHaveLength(0);
});

const firePendingTimeouts = async (
  schedule: () => Promise<void>
): Promise<void> => {
  const pending: (() => void)[] = [];
  const setTimeoutSpy = spyOn(window, "setTimeout").mockImplementation(((
    callback: () => void
  ) => {
    pending.push(callback);
    return pending.length;
  }) as never);
  try {
    await schedule();
  } finally {
    setTimeoutSpy.mockRestore();
  }
  await act(() => {
    for (const callback of pending) {
      callback();
    }
  });
};

test("keeps the vault it opened early when the backend is slow to accept the session", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await firePendingTimeouts(() => mount("checking"));

  expect(text()).toBe("Vault open");
});

test("gives up on a session the backend never checks when nothing opened early", async () => {
  transport = await createAppTransport();
  await firePendingTimeouts(() => mount("checking"));

  expect(text()).toContain("We couldn't check your session.");
  expect(text()).not.toContain("Vault open");
});

test("waits for a cold backend that answers the session check after 10 s", async () => {
  transport = await createAppTransport();
  const timers: { callback: () => void; delay: number }[] = [];
  const setTimeoutSpy = spyOn(window, "setTimeout").mockImplementation(((
    callback: () => void,
    delay = 0
  ) => {
    timers.push({ callback, delay });
    return timers.length;
  }) as never);
  try {
    await mount("checking");
  } finally {
    setTimeoutSpy.mockRestore();
  }
  await act(() => {
    for (const { callback, delay } of timers) {
      if (delay <= 12_000) {
        callback();
      }
    }
  });
  expect(text()).not.toContain("We couldn't check your session.");

  await act(() => answerAuth(true));
  await act(() => transport.reply("getMe", me(profile)));
  expect(text()).toBe("Vault open");
});

test("bootstraps after the backend accepts the session when the server found no owner", async () => {
  transport = await createAppTransport();
  serverProfile(null);
  transport.onCall((call) => {
    if (call.path !== "bootstrapAccount") {
      return Promise.resolve(null);
    }
    transport.reply("getMe", me(profile));
    return Promise.resolve({ status: "ok", teakUserId: profile.id });
  });
  await mount("checking");
  expect(text()).toBe("App frame");
  expect(ensureCalls()).toHaveLength(0);

  // biome-ignore lint/suspicious/noDocumentCookie: the AuthKit callback leaves this cookie, which the boundary reads
  document.cookie = "teak_auth_method=GoogleOAuth";
  await act(() => answerAuth(true));
  await act(transport.settle);
  expect(ensureCalls().map((call) => call.args)).toEqual([
    { body: { authMethod: "GoogleOAuth", platform: "web" } },
  ]);
  expect(text()).toBe("Vault open");
  // biome-ignore lint/suspicious/noDocumentCookie: clears the cookie the test set
  document.cookie = "teak_auth_method=; Max-Age=0";
});

test("asks to sign in again when the backend rejects a session the server opened", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount("checking");
  expect(text()).toBe("Vault open");

  await act(() => answerAuth(false));
  expect(text()).toContain("Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

test("sends a vault the server opened for another owner to sign-in", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount("checking");
  await act(() => answerAuth(true));

  await act(() => transport.reply("getMe", me({ ...profile, id: "teak_B" })));

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

// Opening a linked owner's vault, and bootstrapping a new one once, are
// end-to-end specs (packages/tests: every web spec, and sign-in-entry's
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
  async (status, message) => {
    transport = await createAppTransport();
    transport.seed("getMe", null);
    transport.onCall(async () =>
      status === "quarantined"
        ? { status, reason: "invalid_profile" }
        : { status }
    );
    await mount();

    expect(text()).toContain(message);
    expect(text()).not.toContain("Vault open");
    expect(ensureCalls()).toHaveLength(1);

    await act(() => button("Try again").click());
    expect(ensureCalls()).toHaveLength(2);
  }
);

test("runs ensureUser once and never waits on a pending profile", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", null);
  transport.onCall(async () => ({
    status: "quarantined",
    reason: "profile_pending",
  }));
  await mount();

  expect(ensureCalls()).toHaveLength(1);
  expect(text()).toContain(
    "Your account isn't ready yet. Try again or contact support."
  );
});

test("runs ensureUser again from Try again after it fails", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", null);
  let attempts = 0;
  transport.onCall((call) => {
    if (call.path !== "bootstrapAccount") {
      return Promise.resolve(null);
    }
    attempts += 1;
    if (attempts === 1) {
      return Promise.reject(new Error("Backend unavailable"));
    }
    transport.reply("getMe", me(profile));
    return Promise.resolve({ status: "ok", teakUserId: profile.id });
  });
  setAppApiTokenSource(() => Effect.succeed("token"));
  await mount();
  await act(async () => undefined);
  expect(text()).toContain("We couldn't check your session.");

  await act(async () => button("Try again").click());

  expect(ensureCalls()).toHaveLength(2);
  expect(text()).toContain("Vault open");
});

test("asks to sign in again when the open vault's owner disappears", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", me(profile));
  await mount();
  expect(text()).toContain("Vault open");

  await act(() => transport.reply("getMe", null));

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
  expect(ensureCalls()).toHaveLength(0);
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => undefined
  );
  await act(() => button("Sign in").click());
  expect(replace).toHaveBeenCalledWith("/app/sign-in?renew=1");
  replace.mockRestore();
});

test("sends a vault whose owner changed to sign-in", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", me(profile));
  await mount();

  await act(() => transport.reply("getMe", me({ ...profile, id: "teak_B" })));

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

test("sends a session the backend rejects to sign-in with its current page", async () => {
  transport = await createAppTransport();
  await mount("ended");

  expect(text()).toContain("Please sign in again.");
  expect(transport.requests).toHaveLength(0);
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => undefined
  );
  await act(() => button("Sign in").click());
  expect(replace).toHaveBeenCalledWith(
    "/app/sign-in?renew=1&next=%2Fcards%3Fview%3Dgrid"
  );
  replace.mockRestore();
});

test("keeps the vault open when a token refresh fails on a dropped connection", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", me(profile));
  await mount();
  expect(text()).toContain("Vault open");

  await act(() => setSession({ failed: true }));

  expect(text()).toContain("Vault open");
  expect(text()).not.toContain("We couldn't check your session.");
});

test("offers a retry when no token arrives before the vault opens", async () => {
  transport = await createAppTransport();
  await mount("checking");
  await act(() => setSession({ failed: true }));

  expect(text()).toContain("We couldn't check your session. Please try again.");
  expect(text()).not.toContain("Vault open");
});

test("opens the vault once Try again gets a new token", async () => {
  transport = await createAppTransport();
  transport.seed("getMe", me(profile));
  await mount("checking");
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
  await act(() => setSession({ failed: true }));
  await act(() => button("Try again").click());
  expect(text()).toContain("We couldn't check your session.");

  await act(() => button("Try again").click());
  expect(tries).toBe(2);
  expect(text()).toContain("Vault open");
});

import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000/cards?view=grid" });

const session = { user: { id: "user_A" }, sessionId: "session_A" };
const accessToken: { error?: Error; refresh?: () => Promise<string> } = {};
mock.module("@workos/authkit-tanstack-react-start/client", () => ({
  AuthKitProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({ ...session, loading: false }),
  useAccessToken: () => ({
    error: accessToken.error,
    refresh: () => accessToken.refresh?.() ?? Promise.resolve("token"),
  }),
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { QuerySeedsProvider } = await import("@/lib/queryHooks");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { AppAuthProvider } = await import("../AppDataProvider");
const { WorkosAuthBoundary } = await import("../WorkosAuthBoundary");

const profile = { _id: "teak_A", email: "a@example.test", emailVerified: true };
let root: Root | undefined;
let container: HTMLDivElement;
let transport: Awaited<ReturnType<typeof createAppTransport>>;
let authState = { isAuthenticated: true, isLoading: false };
let answerAuth: ((isAuthenticated: boolean) => void) | undefined;

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  container.remove();
  accessToken.error = undefined;
  accessToken.refresh = undefined;
  seeds = [];
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const fetchAccessToken = async () => "token";
const useSignedIn = () => ({
  isLoading: false,
  isAuthenticated: true,
  fetchAccessToken,
});

let seeds: { args: object; name: string; value: unknown }[] = [];
const serverProfile = (value: unknown) => {
  seeds = [{ name: "auth:getAuthUser", args: {}, value }];
};

// The backend answering is the session token arriving: until then the app
// API is still signing in.
async function mount(authOf = useSignedIn, { backendAnswers = true } = {}) {
  authState = backendAnswers
    ? { isAuthenticated: authOf().isAuthenticated, isLoading: false }
    : { isAuthenticated: false, isLoading: true };
  answerAuth = (isAuthenticated) => {
    authState = { isAuthenticated, isLoading: false };
    root?.render(tree());
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await render();
  await act(transport.settle);
}

const tree = () => (
  <transport.Provider>
    <AppAuthProvider value={authState}>
      <QuerySeedsProvider seeds={seeds as never}>
        <WorkosAuthBoundary loading={<p>App frame</p>}>
          <p>Vault open</p>
        </WorkosAuthBoundary>
      </QuerySeedsProvider>
    </AppAuthProvider>
  </transport.Provider>
);

const render = () => act(() => root?.render(tree()));

const ensureCalls = () =>
  transport.calls.filter(
    (call) => call.path === "workosBootstrap:ensureUserWithSignup"
  );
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

test("opens the vault for a linked owner without running ensureUser", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", profile);
  await mount();

  expect(text()).toContain("Vault open");
  expect(ensureCalls()).toHaveLength(0);
});

test("shows the app frame, not the vault, until the backend accepts the session", async () => {
  // Convex answers no query before it accepts the session (expectAuth).
  transport = await createAppTransport();
  await mount(useSignedIn, { backendAnswers: false });
  expect(text()).toBe("App frame");

  await act(() => answerAuth?.(true));
  await act(() => transport.reply("auth:getAuthUser", profile));
  expect(text()).toBe("Vault open");
});

test("opens the vault from the server's profile while the backend checks the session", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount(useSignedIn, { backendAnswers: false });
  expect(text()).toBe("Vault open");

  await act(() => answerAuth?.(true));
  await act(() => transport.reply("auth:getAuthUser", profile));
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
  await firePendingTimeouts(() =>
    mount(useSignedIn, { backendAnswers: false })
  );

  expect(text()).toBe("Vault open");
});

test("gives up on a session the backend never checks when nothing opened early", async () => {
  transport = await createAppTransport();
  await firePendingTimeouts(() =>
    mount(useSignedIn, { backendAnswers: false })
  );

  expect(text()).toContain("We couldn't check your session.");
  expect(text()).not.toContain("Vault open");
});

test("bootstraps after the backend accepts the session when the server found no owner", async () => {
  transport = await createAppTransport();
  serverProfile(null);
  transport.onCall((call) => {
    if (call.path !== "workosBootstrap:ensureUserWithSignup") {
      return Promise.resolve(null);
    }
    transport.reply("auth:getAuthUser", profile);
    return Promise.resolve({ status: "ok", teakUserId: profile._id });
  });
  await mount(useSignedIn, { backendAnswers: false });
  expect(text()).toBe("App frame");
  expect(ensureCalls()).toHaveLength(0);

  // biome-ignore lint/suspicious/noDocumentCookie: the AuthKit callback leaves this cookie, which the boundary reads
  document.cookie = "teak_auth_method=GoogleOAuth";
  await act(() => answerAuth?.(true));
  expect(ensureCalls().map((call) => call.args)).toEqual([
    { authMethod: "GoogleOAuth", platform: "web" },
  ]);
  expect(text()).toBe("Vault open");
  // biome-ignore lint/suspicious/noDocumentCookie: clears the cookie the test set
  document.cookie = "teak_auth_method=; Max-Age=0";
});

test("asks to sign in again when the backend rejects a session the server opened", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount(useSignedIn, { backendAnswers: false });
  expect(text()).toBe("Vault open");

  await act(() => answerAuth?.(false));
  expect(text()).toContain("Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

test("sends a vault the server opened for another owner to sign-in", async () => {
  transport = await createAppTransport();
  serverProfile(profile);
  await mount(useSignedIn, { backendAnswers: false });
  await act(() => answerAuth?.(true));

  await act(() =>
    transport.reply("auth:getAuthUser", { ...profile, _id: "teak_B" })
  );

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

test("bootstraps a new owner once, then opens the vault", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", null);
  transport.onCall((call) => {
    if (call.path !== "workosBootstrap:ensureUserWithSignup") {
      return Promise.resolve(null);
    }
    // Convex resolves a mutation only after queries reflect its writes.
    transport.reply("auth:getAuthUser", profile);
    return Promise.resolve({ status: "ok", teakUserId: profile._id });
  });
  await mount();

  expect(text()).toContain("Vault open");
  expect(ensureCalls()).toHaveLength(1);
});

test("falls back to ensureUser on a backend that predates ensureUserWithSignup", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", null);
  transport.onCall((call) => {
    if (call.path === "workosBootstrap:ensureUserWithSignup") {
      return Promise.reject(
        new Error(
          "[CONVEX M(workosBootstrap:ensureUserWithSignup)] [Request ID: 1] Server Error\nCould not find public function for 'workosBootstrap:ensureUserWithSignup'."
        )
      );
    }
    if (call.path !== "workosBootstrap:ensureUser") {
      return Promise.resolve(null);
    }
    transport.reply("auth:getAuthUser", profile);
    return Promise.resolve({ status: "ok", teakUserId: profile._id });
  });
  await mount();

  expect(text()).toContain("Vault open");
  expect(
    transport.calls
      .filter((call) => call.path.startsWith("workosBootstrap:"))
      .map((call) => [call.path, call.args])
  ).toEqual([
    ["workosBootstrap:ensureUserWithSignup", { platform: "web" }],
    ["workosBootstrap:ensureUser", {}],
  ]);
});

test("does not fall back when ensureUserWithSignup fails for another reason", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", null);
  transport.onCall((call) =>
    call.path === "workosBootstrap:ensureUserWithSignup"
      ? Promise.reject(new Error("Server Error"))
      : Promise.resolve(null)
  );
  await mount();

  expect(text()).toContain("We couldn't check your session.");
  expect(
    transport.calls.filter((call) => call.path === "workosBootstrap:ensureUser")
  ).toHaveLength(0);
});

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
    transport.seed("auth:getAuthUser", null);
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
  transport.seed("auth:getAuthUser", null);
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
  transport.seed("auth:getAuthUser", null);
  let attempts = 0;
  transport.onCall((call) => {
    if (call.path !== "workosBootstrap:ensureUserWithSignup") {
      return Promise.resolve(null);
    }
    attempts += 1;
    if (attempts === 1) {
      return Promise.reject(new Error("Backend unavailable"));
    }
    transport.reply("auth:getAuthUser", profile);
    return Promise.resolve({ status: "ok", teakUserId: profile._id });
  });
  await mount();
  await act(async () => undefined);
  expect(text()).toContain("We couldn't check your session.");

  await act(async () => button("Try again").click());

  expect(ensureCalls()).toHaveLength(2);
  expect(text()).toContain("Vault open");
});

test("asks to sign in again when the open vault's owner disappears", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", profile);
  await mount();
  expect(text()).toContain("Vault open");

  await act(() => transport.reply("auth:getAuthUser", null));

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
  expect(ensureCalls()).toHaveLength(0);
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => undefined
  );
  await act(() => button("Sign in").click());
  expect(replace).toHaveBeenCalledWith("/sign-in?renew=1");
  replace.mockRestore();
});

test("sends a vault whose owner changed to sign-in", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", profile);
  await mount();

  await act(() =>
    transport.reply("auth:getAuthUser", { ...profile, _id: "teak_B" })
  );

  expect(text()).toContain("Your session changed. Please sign in again.");
  expect(text()).not.toContain("Vault open");
});

test("sends a session Convex rejects to sign-in with its current page", async () => {
  transport = await createAppTransport();
  await mount(() => ({ ...useSignedIn(), isAuthenticated: false }));

  expect(text()).toContain("Please sign in again.");
  expect(transport.requests).toHaveLength(0);
  const replace = spyOn(window.location, "replace").mockImplementation(
    () => undefined
  );
  await act(() => button("Sign in").click());
  expect(replace).toHaveBeenCalledWith(
    "/sign-in?renew=1&next=%2Fcards%3Fview%3Dgrid"
  );
  replace.mockRestore();
});

test("keeps the vault open when a token refresh fails on a dropped connection", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", profile);
  await mount();
  expect(text()).toContain("Vault open");

  accessToken.error = new TypeError("Failed to fetch");
  await render();

  expect(text()).toContain("Vault open");
  expect(text()).not.toContain("We couldn't check your session.");
});

test("offers a retry when no token arrives before the vault opens", async () => {
  transport = await createAppTransport();
  accessToken.error = new TypeError("Failed to fetch");
  await mount(useSignedIn, { backendAnswers: false });

  expect(text()).toContain("We couldn't check your session. Please try again.");
  expect(text()).not.toContain("Vault open");
});

test("opens the vault once a token arrives after a failed retry", async () => {
  transport = await createAppTransport();
  transport.seed("auth:getAuthUser", profile);
  accessToken.error = new TypeError("Failed to fetch");
  accessToken.refresh = () => Promise.reject(new TypeError("Failed to fetch"));
  await mount(useSignedIn, { backendAnswers: false });
  await act(() => button("Try again").click());
  expect(text()).toContain("We couldn't check your session.");

  accessToken.error = undefined;
  await act(() => answerAuth?.(true));

  expect(text()).toContain("Vault open");
});

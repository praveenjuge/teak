import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  EMULATOR_COOKIE_PASSWORD,
} from "@teak/scripts/dev/local-stack/config";
import { createWorkosTestSession } from "@teak/scripts/lib/workos-test-session";
import { Effect } from "effect";
import { createTeakClient, staticTokenProvider } from "teak-sdk";
import { createApiKey, makeAccount, openVault } from "../effect/account";
import { Emulator } from "../effect/emulator";
import { as, V1 } from "../effect/v1";
import { eventually, until } from "../effect/waits";
import { backendClient } from "./backend";

import { E2E_PASSWORD, env, FIXTURE_URLS, uniqueEmail } from "./env";
import {
  type Browser,
  clickReplacedNode,
  expect,
  firstVisible,
  type Locator,
  type Screen,
  type Surface,
} from "./test";

const openSession = (email: string, password: string) =>
  Effect.gen(function* () {
    const emulator = yield* Emulator;
    return yield* emulator.sessionToken(email, password);
  });

export interface AccountState {
  apiKey?: string;
  email: string;
  password?: string;
}

export const clientFor = (apiKey: string) =>
  createTeakClient({
    baseUrl: env.apiUrl,
    tokenProvider: staticTokenProvider(apiKey),
    userAgent: "teak-e2e",
  });

/** A page of the web app: `path` is relative to the app's /app. */
export const appPath = (path: string) =>
  path.startsWith("/")
    ? `${env.appUrl}${path}`
    : new URL(path, `${env.appUrl}/`).toString();

/** An app path as the app's own links write it: `/settings` is `/app/settings`. */
export const appHref = (path: string) =>
  `${new URL(env.appUrl).pathname.replace(/\/+$/, "")}${path}`;

/** `url`'s path inside the web app, /app taken off: `/app/settings` is `/settings`. */
export const appPathname = (url: string): string => {
  const { pathname } = new URL(url);
  const base = new URL(env.appUrl).pathname.replace(/\/+$/, "");
  if (pathname === base) {
    return "/";
  }
  return pathname.startsWith(`${base}/`)
    ? pathname.slice(base.length)
    : pathname;
};

/**
 * Waits until the web app has hydrated, if the browser is on it: its pages
 * are server-rendered, so buttons show before clicks on them do anything.
 * A page on another origin (hosted sign-in), or the hermetic suite's static
 * fixture app, has nothing to wait for.
 */
export const expectHydrated = Effect.fn("expectHydrated")(function* (
  browser: Browser
) {
  // Hermetic runs serve fixture pages that never hydrate.
  if (new URL(env.appUrl).origin === FIXTURE_URLS.appOrigin) {
    return;
  }
  const appOrigin = new URL(env.appUrl).origin;
  yield* Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate(
            (origin) =>
              location.origin !== origin ||
              (document.documentElement.hasAttribute("data-hydrated") &&
                // The signed-in shell's keys can start a moment later.
                (document.querySelector('[data-slot="sidebar-inset"]') ===
                  null ||
                  document.documentElement.hasAttribute(
                    "data-shortcuts-ready"
                  ))),
            appOrigin
          ),
        { timeout: 45_000 }
      )
      .toBe(true)
  );
});

/**
 * The page asks before it goes until it knows an edit is saved, and leaving
 * it would wait for that answer until the test ends.
 */
const leavesFreely = (browser: Browser) =>
  until(
    "the page to know its edits are saved",
    // A test's first page has none open before it.
    Effect.tryPromise(() =>
      browser.evaluate(() =>
        dispatchEvent(new Event("beforeunload", { cancelable: true }))
      )
    ).pipe(Effect.orElseSucceed(() => true)),
    (leaves) => leaves
  );

export const gotoApp = Effect.fn("gotoApp")(function* (
  browser: Browser,
  path: string,
  /** `domcontentloaded` doesn't wait for the page's pictures. */
  waitUntil: "domcontentloaded" | "load" = "load"
) {
  yield* leavesFreely(browser);
  yield* Effect.promise(() => browser.goto(appPath(path), { waitUntil }));
  yield* expectHydrated(browser);
});

/**
 * Opens the next pages without their live connection. A page reads everything
 * again once that is up, which can undo a fixture's failure before the test
 * presses "Try again".
 */
export const withoutLive = (browser: Browser) =>
  Effect.promise(() =>
    browser.addInitScript(() => {
      Reflect.deleteProperty(window, "WebSocket");
    })
  );

/**
 * Starts opening `path` for a test that acts before the app's code arrives:
 * waits only until the server's HTML shows `drawn`, and returns the load still
 * under way. A busy server sends its HTML without the library, which the held
 * code would never fill in, so that one is asked for again.
 */
export const gotoServerDrawn = (
  browser: Browser,
  path: string,
  drawn: Locator
) =>
  eventually(
    `the server's own ${path}`,
    Effect.gen(function* () {
      yield* Effect.promise(() => browser.goto("about:blank"));
      const loaded = browser.goto(appPath(path));
      // The next try cuts this one off.
      loaded.catch(() => undefined);
      yield* Effect.tryPromise(() =>
        expect(drawn).toBeVisible({ timeout: 5000 })
      );
      return { loaded };
    }),
    { timeout: "45 seconds" }
  );

export const reloadApp = Effect.fn("reloadApp")(function* (browser: Browser) {
  yield* leavesFreely(browser);
  yield* Effect.promise(() => browser.reload());
  yield* expectHydrated(browser);
});

export const onScreenText = (screen: Screen, text: string) =>
  screen.getByText(text, { exact: false, visible: true });

/** The library's first card, which a new note is started from. */
export const composerOf = (screen: Screen) =>
  screen.getByRole("button", "New note", { visible: true });

/** The window a note is written in. */
export const noteWindow = (browser: Browser) =>
  browser.locator("[data-note-window]");
export const noteEditor = (browser: Browser) =>
  browser.locator(
    '[data-note-window] [role="textbox"][contenteditable="true"]'
  );

/** Opens a new note from the first card; answers the box it is written in. */
export const newNote = Effect.fn("newNote")(function* ({
  browser,
  screen,
}: Surface) {
  const editor = noteEditor(browser);
  yield* Effect.promise(() => composerOf(screen).click());
  yield* Effect.promise(() => expect(editor).toBeFocused());
  return editor;
});

export const fillAndSubmitTextCard = Effect.fn("fillAndSubmitTextCard")(
  function* (surface: Surface, content: string) {
    const editor = yield* newNote(surface);
    yield* eventually(
      "composer accepts the text",
      Effect.gen(function* () {
        yield* Effect.promise(() => editor.fill(content));
        yield* Effect.promise(() =>
          expect(editor).toHaveText(content, { timeout: 5000 })
        );
      }),
      { timeout: "30 seconds" }
    );
    yield* clickReplacedNode(
      noteWindow(surface.browser).getByRole("button", "Save")
    );
  }
);

export const expectVault = Effect.fn("expectVault")(function* ({
  browser,
  screen,
}: Surface) {
  yield* Effect.promise(() =>
    expect(composerOf(screen)).toBeVisible({ timeout: 45_000 })
  );
  yield* expectHydrated(browser);
});

/**
 * Opens the account's vault as the web app's first sign-in does, waits until
 * its sample cards are saved, then answers a `/v1` client and its session
 * token. A vault still being set up holds the web app on its setup screen for
 * at least five seconds (`VAULT_SETUP_MIN_MS`); a browser opened after this
 * goes straight to the library.
 */
export const waitForAccount = Effect.fn("waitForAccount")(function* (
  email: string,
  password = E2E_PASSWORD
) {
  const { session, teakUserId } = yield* openVault(email, password);
  return { client: backendClient(session), teakUserId, token: session };
});

const emulatorOrigin = () => new URL(env.emulatorUrl).origin;

export const expectHostedSignIn = Effect.fn("expectHostedSignIn")(function* ({
  browser,
  screen,
}: Surface) {
  yield* Effect.promise(() =>
    expect(screen.getByLabel("Email")).toBeVisible({ timeout: 30_000 })
  );
  expect(
    new URL(yield* Effect.promise(() => browser.url())).origin,
    "Sign-in must happen on hosted AuthKit, not a Teak page"
  ).toBe(emulatorOrigin());
});

const submitHostedForm = (screen: Screen) =>
  screen.getByRole("button", "Continue").click();

const enterCredentialsEffect = Effect.fn("enterCredentials")(function* (
  surface: Surface,
  email: string,
  password: string
) {
  const { browser, screen } = surface;
  yield* gotoApp(browser, "/sign-in");
  yield* expectHostedSignIn(surface);
  yield* Effect.promise(() => screen.getByLabel("Email").fill(email));
  yield* Effect.promise(() => submitHostedForm(screen));
  const passwordInput = screen.getByLabel("Password");
  yield* Effect.promise(() => expect(passwordInput).toBeVisible());
  yield* Effect.promise(() => passwordInput.fill(password));
  yield* Effect.promise(() => submitHostedForm(screen));
});

export const signIn = Effect.fn("signIn")(function* (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) {
  const { screen } = surface;
  yield* enterCredentialsEffect(surface, email, password);
  const verify = screen.getByRole("heading", "Verify your email", {
    exact: false,
  });
  const landed = yield* firstVisible([verify, composerOf(screen)], {
    timeout: 30_000,
  });
  if (landed === 0) {
    const emulator = yield* Emulator;
    const { code } = yield* emulator.emailed(
      "email_verification.created",
      email
    );
    if (typeof code !== "string") {
      return yield* Effect.die(new Error("Missing verification code"));
    }
    yield* Effect.promise(() => screen.getByLabel("Code").fill(code));
    yield* Effect.promise(() => submitHostedForm(screen));
    yield* waitForAccount(email, password);
  }
  yield* expectVault(surface);
});

export const expectWrongPassword = Effect.fn("expectWrongPassword")(function* (
  surface: Surface,
  email: string,
  password: string
) {
  const { screen } = surface;
  yield* enterCredentialsEffect(surface, email, password);
  yield* Effect.promise(() =>
    expect(
      screen.getByText("Incorrect password. Try again.", { exact: false })
    ).toBeVisible()
  );
  yield* Effect.promise(() => expect(composerOf(screen)).toHaveCount(0));
});

export const expectSignInRefused = Effect.fn("expectSignInRefused")(function* (
  surface: Surface,
  email: string
) {
  const { browser, screen } = surface;
  yield* gotoApp(browser, "/sign-in");
  yield* expectHostedSignIn(surface);
  yield* Effect.promise(() => screen.getByLabel("Email").fill(email));
  yield* Effect.promise(() => submitHostedForm(screen));
  yield* expectHostedSignIn(surface);
  yield* Effect.promise(() =>
    expect(screen.getByLabel("Password")).toHaveCount(0)
  );
  yield* Effect.promise(() => expect(composerOf(screen)).toHaveCount(0));
});

type SecurityTab = "Connections" | "API keys";

const SETTINGS_PAGES: Record<SecurityTab, { path: string; region: string }> = {
  Connections: { path: "/settings/security", region: "Devices" },
  "API keys": { path: "/settings/integrations", region: "API keys" },
};

export const settingsContentOf = (browser: Browser) =>
  browser.locator('[data-slot="settings-content"]');

export const openSecurity = Effect.fn("openSecurity")(function* (
  { browser, screen }: Surface,
  tab: SecurityTab = "Connections"
) {
  const page = SETTINGS_PAGES[tab];
  yield* gotoApp(browser, page.path);
  yield* Effect.promise(() =>
    expect(screen.getByRole("region", page.region)).toBeVisible({
      timeout: 30_000,
    })
  );
  return settingsContentOf(browser);
});

/** Opens the import dialog and picks what the file comes from. */
export const pickImportSource = Effect.fn("pickImportSource")(function* (
  screen: Screen,
  source: string
) {
  yield* Effect.promise(() =>
    screen
      .getByRole("region", "Import")
      .getByRole("button", "Start import")
      .click()
  );
  const dialog = screen.getByRole("dialog", "Import cards");
  yield* Effect.promise(() =>
    dialog.getByRole("combobox", "Import from").click()
  );
  yield* Effect.promise(() => screen.getByRole("option", source).click());
  return dialog;
});

export const generateApiKey = Effect.fn("generateApiKey")(function* (
  surface: Surface
) {
  const settings = yield* openSecurity(surface, "API keys");
  yield* clickReplacedNode(settings.getByRole("button", "Create key"));
  yield* Effect.promise(() =>
    surface.screen
      .getByRole("dialog", "Create key")
      .getByRole("button", "Create key")
      .click()
  );
  // Effect UI updates the input's live value property, not necessarily its HTML
  // value attribute, so do not use an attribute-prefix CSS selector here.
  const input = surface.screen.getByRole("textbox", "New API key");
  yield* Effect.promise(() => expect(input).toHaveValue(/^teakapi_/));
  const key = yield* Effect.promise(() => input.inputValue());
  yield* Effect.promise(() =>
    surface.screen.getByRole("button", "Done").click()
  );
  yield* Effect.promise(() => expect(input).toHaveCount(0));
  return key;
});

export const apiStatus = Effect.fn("apiStatus")(function* (apiKey: string) {
  const v1 = yield* V1;
  return (yield* v1.send("GET", "/v1/tags").pipe(as(apiKey))).status;
});
const waitForRevocation = (key: string) =>
  until("API key revocation", apiStatus(key), (status) => status === 401);

export const revokeVisibleKey = Effect.fn("revokeVisibleKey")(function* (
  surface: Surface,
  rawKey: string
) {
  const visiblePrefix = rawKey.split("_").slice(0, 4).join("_");
  const settings = yield* openSecurity(surface, "API keys");
  const row = settings.getByRole("listitem").filter({ hasText: visiblePrefix });
  yield* Effect.promise(() => expect(row).toBeVisible());
  yield* Effect.promise(() => row.getByRole("button", /^Revoke /).click());
  yield* Effect.promise(() =>
    surface.screen
      .getByRole("alertdialog")
      .getByRole("button", "Revoke key")
      .click()
  );
  yield* Effect.promise(() => expect(row).toHaveCount(0));
  yield* waitForRevocation(rawKey);
});

interface SessionCookie {
  readonly name: string;
  readonly value: string;
}

/**
 * The account's AuthKit session sealed into the `wos-session` cookie the
 * web app reads, as its own callback would.
 */
export const sealedSession = (email: string, password = E2E_PASSWORD) =>
  Effect.promise(() =>
    createWorkosTestSession({
      account: { email, password },
      apiKey: EMULATOR_API_KEY,
      apiOrigin: env.emulatorUrl,
      clientId: EMULATOR_CLIENT_ID,
      cookiePassword: EMULATOR_COOKIE_PASSWORD,
      redirectUri: appPath("/callback"),
    })
  ).pipe(Effect.map(({ cookie }): SessionCookie => cookie));

export const setSessionCookie = (browser: Browser, cookie: SessionCookie) =>
  Effect.promise(() =>
    browser.setCookies([
      {
        url: env.appUrl,
        name: cookie.name,
        value: cookie.value,
        httpOnly: true,
        sameSite: "Lax",
      },
    ])
  );

/**
 * Signs the browser in without the hosted pages, then opens the library.
 * The sign-up and sign-in specs go through the hosted pages instead
 * (`signIn`).
 */
export const signInWithCookie = Effect.fn("signInWithCookie")(function* (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) {
  yield* setSessionCookie(
    surface.browser,
    yield* sealedSession(email, password)
  );
  yield* gotoApp(surface.browser, "/");
  yield* expectVault(surface);
});

export interface SignUpOptions {
  emailVerified?: boolean;
  /** Sign in through the hosted pages rather than with a sealed cookie. */
  hostedSignIn?: boolean;
}

export const signUp = Effect.fn("signUp")(function* (
  surface: Surface,
  label: string,
  options: SignUpOptions = {}
) {
  const email = uniqueEmail(label);
  const emailVerified = options.emailVerified ?? true;
  const emulator = yield* Emulator;
  yield* emulator.createUser({ email, emailVerified, password: E2E_PASSWORD });
  if (!emailVerified || options.hostedSignIn) {
    if (emailVerified) {
      yield* waitForAccount(email);
    }
    yield* signIn(surface, email);
    return email;
  }
  yield* waitForAccount(email);
  yield* signInWithCookie(surface, email);
  return email;
});

export const createApiKeyFor = Effect.fn("createApiKeyFor")(function* (
  email: string,
  password = E2E_PASSWORD
) {
  const session = yield* openSession(email, password);
  return (yield* createApiKey(session)).key;
});

/**
 * A signed-in browser account with an API key. The key comes from the API
 * unless `keyFromSettings`, which makes it in Settings → Integrations.
 */
export const createAccount = Effect.fn("createAccount")(function* (
  surface: Surface,
  label = "acct",
  options: SignUpOptions & { keyFromSettings?: boolean } = {}
) {
  const email = yield* signUp(surface, label, options);
  return {
    email,
    apiKey: options.keyFromSettings
      ? yield* generateApiKey(surface)
      : yield* createApiKeyFor(email),
  };
});

export const createApiAccount = Effect.fn("createApiAccount")(function* (
  label: string
) {
  const { apiKey, email } = yield* makeAccount(label);
  return { apiKey, email };
});

export const deleteAccountViaUi = Effect.fn("deleteAccountViaUi")(function* (
  surface: Surface,
  account: AccountState
) {
  const { browser, screen } = surface;
  yield* gotoApp(browser, "/settings/security");
  yield* Effect.promise(() =>
    screen.getByRole("button", /delete your account/i).click()
  );
  yield* Effect.promise(() =>
    expect(
      screen.getByRole("dialog", "Delete Account", { exact: false })
    ).toBeVisible()
  );
  yield* Effect.promise(() =>
    browser.locator("#deleteConfirm").fill("delete account")
  );
  yield* Effect.promise(() =>
    screen.getByRole("button", "Delete account", { exact: false }).click()
  );
  yield* expectHostedSignIn(surface);
  const { apiKey } = account;
  if (apiKey) {
    yield* waitForRevocation(apiKey);
  }
  const emulator = yield* Emulator;
  yield* until(
    "account deletion",
    emulator.findUser(account.email),
    (user) => user === null,
    { timeout: "60 seconds" }
  );
});

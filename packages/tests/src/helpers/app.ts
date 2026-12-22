import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  EMULATOR_COOKIE_PASSWORD,
} from "@teak/scripts/dev/local-stack/config";
import { createWorkosTestSession } from "@teak/scripts/lib/workos-test-session";
import { Effect, flow } from "effect";
import { createTeakClient, staticTokenProvider } from "teak-sdk";
import { createApiKey, makeAccount, openVault } from "../effect/account";
import { Emulator } from "../effect/emulator";
import { runSpec } from "../effect/suite";
import { as, V1 } from "../effect/v1";
import { eventually, until } from "../effect/waits";
import { backendClient } from "./backend";

import { E2E_PASSWORD, env, FIXTURE_URLS, uniqueEmail } from "./env";
import {
  type Browser,
  clickReplacedNode,
  expect,
  firstVisibleEffect,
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
const expectHydratedEffect = Effect.fn("expectHydrated")(function* (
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
export const expectHydrated = flow(expectHydratedEffect, Effect.runPromise);

export const gotoAppEffect = Effect.fn("gotoApp")(function* (
  browser: Browser,
  path: string
) {
  yield* Effect.promise(() => browser.goto(appPath(path)));
  yield* expectHydratedEffect(browser);
});
export const gotoApp = flow(gotoAppEffect, Effect.runPromise);

const reloadAppEffect = Effect.fn("reloadApp")(function* (browser: Browser) {
  yield* Effect.promise(() => browser.reload());
  yield* expectHydratedEffect(browser);
});
export const reloadApp = flow(reloadAppEffect, Effect.runPromise);

export const onScreenText = (screen: Screen, text: string) =>
  screen.getByText(text, { exact: false, visible: true });

export const composerOf = (screen: Screen) =>
  screen.getByRole("textbox", "Markdown content", { visible: true });

const fillAndSubmitTextCardEffect = Effect.fn("fillAndSubmitTextCard")(
  function* ({ browser }: Surface, content: string) {
    const editor = browser
      .locator('form[data-card-creation-status="ready"]')
      .getByRole("textbox", "Markdown content");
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
      browser
        .locator("form[data-card-creation-status]")
        .getByRole("button", "Save")
    );
  }
);
export const fillAndSubmitTextCard = flow(
  fillAndSubmitTextCardEffect,
  Effect.runPromise
);

const expectVaultEffect = Effect.fn("expectVault")(function* ({
  browser,
  screen,
}: Surface) {
  yield* Effect.promise(() =>
    expect(composerOf(screen)).toBeVisible({ timeout: 45_000 })
  );
  yield* expectHydratedEffect(browser);
});
export const expectVault = flow(expectVaultEffect, Effect.runPromise);

/**
 * Opens the account's Teak vault the way the web app's first sign-in does
 * and waits until its sample cards are saved (`openVault` in the Effect
 * harness), then answers a `/v1` client and the session token it signs in
 * with. A vault still being set up holds the web app on its setup screen
 * for at least five seconds (`VAULT_SETUP_MIN_MS`), so a browser opened
 * after this goes straight to the library.
 */
const waitForAccountEffect = Effect.fn("waitForAccount")(function* (
  email: string,
  password = E2E_PASSWORD
) {
  const { session, teakUserId } = yield* openVault(email, password);
  return { client: backendClient(session), teakUserId, token: session };
});
export const waitForAccount = flow(waitForAccountEffect, runSpec);

const emulatorOrigin = () => new URL(env.emulatorUrl).origin;

const expectHostedSignInEffect = Effect.fn("expectHostedSignIn")(function* ({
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
export const expectHostedSignIn = flow(
  expectHostedSignInEffect,
  Effect.runPromise
);

const submitHostedForm = (screen: Screen) =>
  screen.getByRole("button", "Continue").click();

const enterCredentialsEffect = Effect.fn("enterCredentials")(function* (
  surface: Surface,
  email: string,
  password: string
) {
  const { browser, screen } = surface;
  yield* gotoAppEffect(browser, "/sign-in");
  yield* expectHostedSignInEffect(surface);
  yield* Effect.promise(() => screen.getByLabel("Email").fill(email));
  yield* Effect.promise(() => submitHostedForm(screen));
  const passwordInput = screen.getByLabel("Password");
  yield* Effect.promise(() => expect(passwordInput).toBeVisible());
  yield* Effect.promise(() => passwordInput.fill(password));
  yield* Effect.promise(() => submitHostedForm(screen));
});

const signInEffect = Effect.fn("signIn")(function* (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) {
  const { screen } = surface;
  yield* enterCredentialsEffect(surface, email, password);
  const verify = screen.getByRole("heading", "Verify your email", {
    exact: false,
  });
  const landed = yield* firstVisibleEffect([verify, composerOf(screen)], {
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
    yield* waitForAccountEffect(email, password);
  }
  yield* expectVaultEffect(surface);
});
export const signIn = flow(signInEffect, runSpec);

const expectWrongPasswordEffect = Effect.fn("expectWrongPassword")(function* (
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
export const expectWrongPassword = flow(
  expectWrongPasswordEffect,
  Effect.runPromise
);

const expectSignInRefusedEffect = Effect.fn("expectSignInRefused")(function* (
  surface: Surface,
  email: string
) {
  const { browser, screen } = surface;
  yield* gotoAppEffect(browser, "/sign-in");
  yield* expectHostedSignInEffect(surface);
  yield* Effect.promise(() => screen.getByLabel("Email").fill(email));
  yield* Effect.promise(() => submitHostedForm(screen));
  yield* expectHostedSignInEffect(surface);
  yield* Effect.promise(() =>
    expect(screen.getByLabel("Password")).toHaveCount(0)
  );
  yield* Effect.promise(() => expect(composerOf(screen)).toHaveCount(0));
});
export const expectSignInRefused = flow(
  expectSignInRefusedEffect,
  Effect.runPromise
);

type SecurityTab = "Connections" | "API keys";

const SETTINGS_PAGES: Record<SecurityTab, { path: string; region: string }> = {
  Connections: { path: "/settings/security", region: "Devices" },
  "API keys": { path: "/settings/integrations", region: "API keys" },
};

export const settingsContentOf = (browser: Browser) =>
  browser.locator('[data-slot="settings-content"]');

export const openSecurityEffect = Effect.fn("openSecurity")(function* (
  { browser, screen }: Surface,
  tab: SecurityTab = "Connections"
) {
  const page = SETTINGS_PAGES[tab];
  yield* gotoAppEffect(browser, page.path);
  yield* Effect.promise(() =>
    expect(screen.getByRole("region", page.region)).toBeVisible({
      timeout: 30_000,
    })
  );
  return settingsContentOf(browser);
});
export const openSecurity = flow(openSecurityEffect, Effect.runPromise);

const generateApiKeyEffect = Effect.fn("generateApiKey")(function* (
  surface: Surface
) {
  const settings = yield* openSecurityEffect(surface, "API keys");
  yield* clickReplacedNode(settings.getByRole("button", "Create key"));
  // Effect UI updates the input's live value property, not necessarily its HTML
  // value attribute, so do not use an attribute-prefix CSS selector here.
  const input = surface.browser
    .locator('[data-slot="settings-content"] input[readonly]')
    .first();
  yield* Effect.promise(() => expect(input).toHaveValue(/^teakapi_/));
  return yield* Effect.promise(() => input.inputValue());
});
export const generateApiKey = flow(generateApiKeyEffect, Effect.runPromise);

const apiStatusEffect = Effect.fn("apiStatus")(function* (apiKey: string) {
  const v1 = yield* V1;
  return (yield* v1.send("GET", "/v1/tags").pipe(as(apiKey))).status;
});
export const apiStatus = flow(apiStatusEffect, runSpec);
const waitForRevocation = (key: string) =>
  until("API key revocation", apiStatusEffect(key), (status) => status === 401);

const revokeVisibleKeyEffect = Effect.fn("revokeVisibleKey")(function* (
  surface: Surface,
  rawKey: string
) {
  const visiblePrefix = rawKey.split("_").slice(0, 4).join("_");
  const settings = yield* openSecurityEffect(surface, "API keys");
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
export const revokeVisibleKey = flow(revokeVisibleKeyEffect, runSpec);

/**
 * Signs the browser in without the hosted pages: seals the account's
 * AuthKit session into the `wos-session` cookie the web app reads, as its
 * own callback would, then opens the library. The sign-up and sign-in specs
 * go through the hosted pages instead (`signIn`).
 */
const signInWithCookieEffect = Effect.fn("signInWithCookie")(function* (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) {
  const session = yield* Effect.promise(() =>
    createWorkosTestSession({
      account: { email, password },
      apiKey: EMULATOR_API_KEY,
      apiOrigin: env.emulatorUrl,
      clientId: EMULATOR_CLIENT_ID,
      cookiePassword: EMULATOR_COOKIE_PASSWORD,
      redirectUri: appPath("/callback"),
    })
  );
  yield* Effect.promise(() =>
    surface.browser.setCookies([
      {
        url: env.appUrl,
        name: session.cookie.name,
        value: session.cookie.value,
        httpOnly: true,
        sameSite: "Lax",
      },
    ])
  );
  yield* gotoAppEffect(surface.browser, "/");
  yield* expectVaultEffect(surface);
});
export const signInWithCookie = flow(signInWithCookieEffect, Effect.runPromise);

export interface SignUpOptions {
  emailVerified?: boolean;
  /** Sign in through the hosted pages rather than with a sealed cookie. */
  hostedSignIn?: boolean;
}

export const signUpEffect = Effect.fn("signUp")(function* (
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
      yield* waitForAccountEffect(email);
    }
    yield* signInEffect(surface, email);
    return email;
  }
  yield* waitForAccountEffect(email);
  yield* signInWithCookieEffect(surface, email);
  return email;
});
export const signUp = flow(signUpEffect, runSpec);

const createApiKeyForEffect = Effect.fn("createApiKeyFor")(function* (
  email: string,
  password = E2E_PASSWORD
) {
  const session = yield* openSession(email, password);
  return (yield* createApiKey(session)).key;
});
export const createApiKeyFor = flow(createApiKeyForEffect, runSpec);

/**
 * A signed-in browser account with an API key. The key comes from the API
 * unless `keyFromSettings`, which makes it in Settings → Integrations.
 */
const createAccountEffect = Effect.fn("createAccount")(function* (
  surface: Surface,
  label = "acct",
  options: SignUpOptions & { keyFromSettings?: boolean } = {}
) {
  const email = yield* signUpEffect(surface, label, options);
  return {
    email,
    apiKey: options.keyFromSettings
      ? yield* generateApiKeyEffect(surface)
      : yield* createApiKeyForEffect(email),
  };
});
export const createAccount = flow(createAccountEffect, runSpec);

const createApiAccountEffect = Effect.fn("createApiAccount")(function* (
  label: string
) {
  const { apiKey, email } = yield* makeAccount(label);
  return { apiKey, email };
});
export const createApiAccount = flow(createApiAccountEffect, runSpec);

const deleteAccountViaUiEffect = Effect.fn("deleteAccountViaUi")(function* (
  surface: Surface,
  account: AccountState
) {
  const { browser, screen } = surface;
  yield* gotoAppEffect(browser, "/settings/security");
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
  yield* expectHostedSignInEffect(surface);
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
export const deleteAccountViaUi = flow(deleteAccountViaUiEffect, runSpec);

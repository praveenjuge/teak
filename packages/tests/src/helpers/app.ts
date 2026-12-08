import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  EMULATOR_COOKIE_PASSWORD,
} from "@teak/scripts/dev/local-stack/config";
import { createWorkosTestSession } from "@teak/scripts/lib/workos-test-session";
import { createTeakClient } from "teak-sdk";
import { type BackendClient, backendClient, v1 } from "./backend";
import {
  createEmulatorUser,
  findEmulatorUser,
  sessionTokenFor,
  waitForEmailedEvent,
} from "./emulator";
import { E2E_PASSWORD, env, FIXTURE_URLS, uniqueEmail } from "./env";
import {
  type Browser,
  clickRetryingReplacedNode,
  expect,
  firstVisible,
  retry,
  type Screen,
  type Surface,
} from "./test";

export interface AccountState {
  apiKey?: string;
  email: string;
  password?: string;
}

export const clientFor = (apiKey: string) =>
  createTeakClient({
    baseUrl: env.apiUrl,
    tokenProvider: { getAccessToken: async () => apiKey },
    userAgent: "teak-e2e",
  });

export const appPath = (path: string) => new URL(path, env.appUrl).toString();

/**
 * Waits until the web app has hydrated, if the browser is on it: its pages
 * are server-rendered, so buttons show before clicks on them do anything.
 * A page on another origin (hosted sign-in), or the hermetic suite's static
 * fixture app, has nothing to wait for.
 */
export const expectHydrated = async (browser: Browser) => {
  if (env.appUrl === FIXTURE_URLS.appOrigin) {
    return;
  }
  const appOrigin = new URL(env.appUrl).origin;
  await expect
    .poll(
      () =>
        browser.evaluate(
          (origin) =>
            location.origin !== origin ||
            document.documentElement.hasAttribute("data-hydrated"),
          appOrigin
        ),
      { timeout: 45_000 }
    )
    .toBe(true);
};

export const gotoApp = async (browser: Browser, path: string) => {
  await browser.goto(appPath(path));
  await expectHydrated(browser);
};

export const reloadApp = async (browser: Browser) => {
  await browser.reload();
  await expectHydrated(browser);
};

export const onScreenText = (screen: Screen, text: string) =>
  screen.getByText(text, { exact: false, visible: true });

export const composerOf = (screen: Screen) =>
  screen.getByRole("textbox", "Markdown content", { visible: true });

export const fillAndSubmitTextCard = async (
  { browser }: Surface,
  content: string
) => {
  const editor = browser
    .locator('form[data-card-creation-status="ready"]')
    .getByRole("textbox", "Markdown content");
  await retry(
    async () => {
      await editor.fill(content);
      await expect(editor).toHaveText(content, { timeout: 5000 });
    },
    { timeout: 30_000 }
  );
  await clickRetryingReplacedNode(
    browser
      .locator("form[data-card-creation-status]")
      .getByRole("button", "Save")
  );
};

export const expectVault = async ({ browser, screen }: Surface) => {
  await expect(composerOf(screen)).toBeVisible({ timeout: 45_000 });
  await expectHydrated(browser);
};

interface Bootstrap {
  reason?: string;
  status: "ok" | "verify_email" | "frozen" | "quarantined";
  teakUserId?: string;
}

/**
 * Opens the account's Teak vault the way the web app's first sign-in does
 * (`POST /v1/me/bootstrap`), retrying until it answers `ok` (a cold Worker
 * can refuse the first calls), waits until its sample cards are saved, and
 * answers a `/v1` client and the session token it signs in with. A vault
 * still being set up holds the web app on its setup screen for at least
 * five seconds (`VAULT_SETUP_MIN_MS`), so a browser opened after this goes
 * straight to the library.
 */
export const waitForAccount = async (
  email: string,
  password = E2E_PASSWORD
): Promise<{ client: BackendClient; teakUserId: string; token: string }> => {
  const token = await sessionTokenFor(email, password);
  let teakUserId = "";
  await expect
    .poll(
      async () => {
        const answer = await v1<Bootstrap>(token, "POST", "/v1/me/bootstrap", {
          platform: "web",
        }).catch(() => null);
        teakUserId = answer?.teakUserId ?? "";
        return answer?.status;
      },
      {
        message: `the Teak account for ${email}`,
        timeout: 45_000,
        intervals: [250, 500, 1000],
      }
    )
    .toBe("ok");
  await expect
    .poll(
      async () =>
        (await v1<{ status: string }>(token, "GET", "/v1/vault-setup")).status,
      { message: `the sample cards for ${email}`, timeout: 45_000 }
    )
    .toBe("ready");
  return { client: backendClient(token), teakUserId, token };
};

const emulatorOrigin = () => new URL(env.emulatorUrl).origin;

export const expectHostedSignIn = async ({ browser, screen }: Surface) => {
  await expect(screen.getByLabel("Email")).toBeVisible({ timeout: 30_000 });
  expect(
    new URL(await browser.url()).origin,
    "Sign-in must happen on hosted AuthKit, not a Teak page"
  ).toBe(emulatorOrigin());
};

const submitHostedForm = (screen: Screen) =>
  screen.getByRole("button", "Continue").click();

const enterCredentials = async (
  surface: Surface,
  email: string,
  password: string
) => {
  const { browser, screen } = surface;
  await gotoApp(browser, "/sign-in");
  await expectHostedSignIn(surface);
  await screen.getByLabel("Email").fill(email);
  await submitHostedForm(screen);
  const passwordInput = screen.getByLabel("Password");
  await expect(passwordInput).toBeVisible();
  await passwordInput.fill(password);
  await submitHostedForm(screen);
};

export const signIn = async (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) => {
  const { screen } = surface;
  await enterCredentials(surface, email, password);
  const verify = screen.getByRole("heading", "Verify your email", {
    exact: false,
  });
  const landed = await firstVisible([verify, composerOf(screen)], {
    timeout: 30_000,
  });
  if (landed === 0) {
    const { code } = await waitForEmailedEvent<{ code: string; email: string }>(
      "email_verification.created",
      email
    );
    await screen.getByLabel("Code").fill(code);
    await submitHostedForm(screen);
    await waitForAccount(email, password);
  }
  await expectVault(surface);
};

export const expectWrongPassword = async (
  surface: Surface,
  email: string,
  password: string
) => {
  const { screen } = surface;
  await enterCredentials(surface, email, password);
  await expect(
    screen.getByText("Incorrect password. Try again.", { exact: false })
  ).toBeVisible();
  await expect(composerOf(screen)).toHaveCount(0);
};

export const expectSignInRefused = async (surface: Surface, email: string) => {
  const { browser, screen } = surface;
  await gotoApp(browser, "/sign-in");
  await expectHostedSignIn(surface);
  await screen.getByLabel("Email").fill(email);
  await submitHostedForm(screen);
  await expectHostedSignIn(surface);
  await expect(screen.getByLabel("Password")).toHaveCount(0);
  await expect(composerOf(screen)).toHaveCount(0);
};

type SecurityTab = "Connections" | "API keys";

const SETTINGS_PAGES: Record<SecurityTab, { path: string; region: string }> = {
  Connections: { path: "/settings/security", region: "Devices" },
  "API keys": { path: "/settings/integrations", region: "API keys" },
};

export const settingsContentOf = (browser: Browser) =>
  browser.locator('[data-slot="settings-content"]');

export const openSecurity = async (
  { browser, screen }: Surface,
  tab: SecurityTab = "Connections"
) => {
  const page = SETTINGS_PAGES[tab];
  await gotoApp(browser, page.path);
  await expect(screen.getByRole("region", page.region)).toBeVisible({
    timeout: 30_000,
  });
  return settingsContentOf(browser);
};

export const generateApiKey = async (surface: Surface) => {
  const settings = await openSecurity(surface, "API keys");
  await clickRetryingReplacedNode(settings.getByRole("button", "Create key"));
  // React updates the input's live value property, not necessarily its HTML
  // value attribute, so do not use an attribute-prefix CSS selector here.
  const input = surface.browser
    .locator('[data-slot="settings-content"] input[readonly]')
    .first();
  await expect(input).toHaveValue(/^teakapi_/);
  return input.inputValue();
};

export const apiStatus = async (apiKey: string) =>
  (
    await fetch(`${env.apiUrl}/v1/tags`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
  ).status;

export const revokeVisibleKey = async (surface: Surface, rawKey: string) => {
  const visiblePrefix = rawKey.split("_").slice(0, 4).join("_");
  const settings = await openSecurity(surface, "API keys");
  const row = settings.getByRole("listitem").filter({ hasText: visiblePrefix });
  await expect(row).toBeVisible();
  await row.getByRole("button", /^Revoke /).click();
  await surface.screen
    .getByRole("alertdialog")
    .getByRole("button", "Revoke key")
    .click();
  await expect(row).toHaveCount(0);
  await expect.poll(() => apiStatus(rawKey), { timeout: 15_000 }).toBe(401);
};

/**
 * Signs the browser in without the hosted pages: seals the account's
 * AuthKit session into the `wos-session` cookie the web app reads, as its
 * own callback would, then opens the library. The sign-up and sign-in specs
 * go through the hosted pages instead (`signIn`).
 */
export const signInWithCookie = async (
  surface: Surface,
  email: string,
  password = E2E_PASSWORD
) => {
  const session = await createWorkosTestSession({
    account: { email, password },
    apiKey: EMULATOR_API_KEY,
    apiOrigin: env.emulatorUrl,
    clientId: EMULATOR_CLIENT_ID,
    cookiePassword: EMULATOR_COOKIE_PASSWORD,
    redirectUri: appPath("/callback"),
  });
  await surface.browser.setCookies([
    {
      url: env.appUrl,
      name: session.cookie.name,
      value: session.cookie.value,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await gotoApp(surface.browser, "/");
  await expectVault(surface);
};

export interface SignUpOptions {
  emailVerified?: boolean;
  /** Sign in through the hosted pages rather than with a sealed cookie. */
  hostedSignIn?: boolean;
}

export const signUp = async (
  surface: Surface,
  label: string,
  options: SignUpOptions = {}
) => {
  const email = uniqueEmail(label);
  const emailVerified = options.emailVerified ?? true;
  await createEmulatorUser({ email, emailVerified, password: E2E_PASSWORD });
  if (!emailVerified || options.hostedSignIn) {
    if (emailVerified) {
      await waitForAccount(email);
    }
    await signIn(surface, email);
    return email;
  }
  await waitForAccount(email);
  await signInWithCookie(surface, email);
  return email;
};

/** A new API key for the account, made as Settings makes one. */
export const createApiKeyFor = async (email: string, password = E2E_PASSWORD) =>
  (
    await v1<{ key: string }>(
      await sessionTokenFor(email, password),
      "POST",
      "/v1/api-keys",
      { name: "E2E" }
    )
  ).key;

/**
 * A signed-in browser account with an API key. The key comes from the API
 * unless `keyFromSettings`, which makes it in Settings → Integrations.
 */
export const createAccount = async (
  surface: Surface,
  label = "acct",
  options: SignUpOptions & { keyFromSettings?: boolean } = {}
): Promise<AccountState> => {
  const email = await signUp(surface, label, options);
  return {
    email,
    apiKey: options.keyFromSettings
      ? await generateApiKey(surface)
      : await createApiKeyFor(email),
  };
};

export const createApiAccount = async (
  label: string
): Promise<Required<Pick<AccountState, "apiKey" | "email">>> => {
  const email = uniqueEmail(label);
  await createEmulatorUser({
    email,
    emailVerified: true,
    password: E2E_PASSWORD,
  });
  await waitForAccount(email);
  return { email, apiKey: await createApiKeyFor(email) };
};

export const deleteAccountViaUi = async (
  surface: Surface,
  account: AccountState
) => {
  const { browser, screen } = surface;
  await gotoApp(browser, "/settings/security");
  await screen.getByRole("button", /delete your account/i).click();
  await expect(
    screen.getByRole("dialog", "Delete Account", { exact: false })
  ).toBeVisible();
  await browser.locator("#deleteConfirm").fill("delete account");
  await screen.getByRole("button", "Delete account", { exact: false }).click();
  await expectHostedSignIn(surface);
  const { apiKey } = account;
  if (apiKey) {
    await expect.poll(() => apiStatus(apiKey), { timeout: 15_000 }).toBe(401);
  }
  await expect
    .poll(() => findEmulatorUser(account.email), { timeout: 60_000 })
    .toBeNull();
};

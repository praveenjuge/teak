import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { readyAccount } from "../helpers/accounts";
import { setSessionCookie } from "../helpers/app";
import { type Browser, test as base } from "../helpers/test";
import { EditorLibrary } from "./editor-library";

export { expect } from "../helpers/test";

/**
 * Takes the app's service worker away. As it takes over a new page, a request
 * can pass through it and by `browser.route`, so a spec that holds or answers
 * one missed it now and then.
 */
const withoutServiceWorker = (browser: Browser) =>
  Effect.promise(() =>
    browser.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, "serviceWorker");
    })
  );

const signedInTest = (options: { serviceWorker: boolean }) =>
  base
    .extend<{ account: { email: string; session: string } }>({
      account: ({ browser }, use) =>
        runSpec(
          Effect.gen(function* () {
            const account = yield* readyAccount;
            yield* setSessionCookie(browser, account.cookie);
            if (!options.serviceWorker) {
              yield* withoutServiceWorker(browser);
            }
            yield* Effect.promise(() => use(account));
          })
        ),
    })
    .extend<{ library: EditorLibrary; webAccount: string }>({
      webAccount: ({ account }, use) => use(account.email),
      library: ({ account, browser, screen }, use) =>
        use(new EditorLibrary({ browser, screen }, account.session)),
    });

/**
 * A browser signed in to an account of its own, with no page open yet: the
 * test opens the one it wants (`gotoApp`), so no test loads the library
 * only to leave it. `webAccount` is the account's email; `library` also
 * reads and writes its cards.
 */
export const test = signedInTest({ serviceWorker: false });

/** The same, for what the app's service worker does. */
export const serviceWorkerTest = signedInTest({ serviceWorker: true });

export const generateTestContent = (prefix = "Test") =>
  `${prefix} content ${Date.now()}`;

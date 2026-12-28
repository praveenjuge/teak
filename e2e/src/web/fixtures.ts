import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { readyAccount } from "../helpers/accounts";
import { setSessionCookie } from "../helpers/app";
import { type Surface, test as base } from "../helpers/test";
import { EditorLibrary } from "./editor-library";

export { expect } from "../helpers/test";

const signedIn = ({ browser }: Surface) =>
  Effect.gen(function* () {
    const account = yield* readyAccount;
    yield* setSessionCookie(browser, account.cookie);
    return account;
  });

/**
 * A browser signed in to an account of its own, with no page open yet: the
 * test opens the one it wants (`gotoApp`), so no test loads the library
 * only to leave it. `webAccount` is the account's email; `library` also
 * reads and writes its cards.
 */
export const test = base
  .extend<{ account: { email: string; session: string } }>({
    account: ({ browser, screen }, use) =>
      runSpec(
        signedIn({ browser, screen }).pipe(
          Effect.flatMap((account) => Effect.promise(() => use(account)))
        )
      ),
  })
  .extend<{ library: EditorLibrary; webAccount: string }>({
    webAccount: ({ account }, use) => use(account.email),
    library: ({ account, browser, screen }, use) =>
      use(new EditorLibrary({ browser, screen }, account.session)),
  });

export const generateTestContent = (prefix = "Test") =>
  `${prefix} content ${Date.now()}`;

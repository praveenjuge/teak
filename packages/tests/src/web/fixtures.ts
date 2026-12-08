import { signUp } from "../helpers/app";
import { sessionTokenFor } from "../helpers/emulator";
import { E2E_PASSWORD } from "../helpers/env";
import { test as base } from "../helpers/test";
import { EditorLibrary } from "./editor-library";

export { expect } from "../helpers/test";

export const test = base
  .extend<{ webAccount: string }>({
    // A fresh account per test, signed in with a sealed session cookie:
    // the hosted sign-in pages have their own specs (sign-in-entry, 01-signup).
    webAccount: async ({ browser, screen }, use) => {
      await use(await signUp({ browser, screen }, "web"));
    },
  })
  .extend<{ library: EditorLibrary }>({
    library: async ({ browser, screen, webAccount }, use) => {
      await use(
        new EditorLibrary(
          { browser, screen },
          await sessionTokenFor(webAccount, E2E_PASSWORD)
        )
      );
    },
  });

export const generateTestContent = (prefix = "Test") =>
  `${prefix} content ${Date.now()}`;

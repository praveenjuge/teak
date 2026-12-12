import { Effect } from "effect";
import { purgeCard } from "../effect/cards";
import { Emulator } from "../effect/emulator";
import { runSpec } from "../effect/suite";
import { as } from "../effect/v1";
import { signUpEffect } from "../helpers/app";
import { E2E_PASSWORD } from "../helpers/env";
import { test as base } from "../helpers/test";
import { EditorLibrary } from "./editor-library";

export { expect } from "../helpers/test";

export const test = base
  .extend<{ webAccount: string }>({
    webAccount: ({ browser, screen }, use) =>
      runSpec(
        signUpEffect({ browser, screen }, "web").pipe(
          Effect.flatMap((email) => Effect.promise(() => use(email)))
        )
      ),
  })
  .extend<{ library: EditorLibrary }>({
    library: ({ browser, screen, webAccount }, use) =>
      runSpec(
        Effect.gen(function* () {
          const emulator = yield* Emulator;
          const token = yield* emulator.sessionToken(webAccount, E2E_PASSWORD);
          const library = new EditorLibrary({ browser, screen }, token);
          yield* Effect.addFinalizer(() =>
            Effect.forEach(
              new Set(library.ids),
              (id) =>
                purgeCard(id).pipe(
                  as(token),
                  Effect.catchCause((cause) =>
                    Effect.logWarning(`cleaning up card ${id} failed`, cause)
                  )
                ),
              { concurrency: 4, discard: true }
            )
          );
          yield* Effect.promise(() => use(library));
        })
      ),
  });

export const generateTestContent = (prefix = "Test") =>
  `${prefix} content ${Date.now()}`;

import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import {
  clientFor,
  composerOf,
  newNote,
  createAccount,
  generateApiKey,
  gotoApp,
  openSecurity,
  revokeVisibleKey,
} from "../helpers/app";
import { describe, expect } from "../helpers/test";

let email = "";
let apiKey = "";

describe("web core journey", { serial: true }, () => {
  effectTest(
    "web journey covers cards, search, settings, and a revoked key",
    {
      timeout: 180_000,
    },
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const surface = { browser, screen };
        const account = yield* createAccount(surface, "web-core");
        email = account.email;
        apiKey = account.apiKey ?? "";
        expect(apiKey, "web-core API key").toMatch(/^teakapi_/);
        const api = clientFor(apiKey);
        const marker = `e2e-${Date.now()}`;
        const rawMarkdown = `${marker} <script>alert("xss")</script>`;
        const expectedMarkdown = new RegExp(
          `^${marker} (\\\\<|&lt;)script(>|&gt;)alert\\("xss"\\)(\\\\<|&lt;)/script(>|&gt;)$`
        );
        const dialogTrap: string[] = [];
        yield* Effect.promise(() =>
          browser.onDialog((dialog) =>
            runSpec(
              Effect.gen(function* () {
                dialogTrap.push(dialog.message);
                yield* Effect.promise(() => dialog.dismiss());
              })
            )
          )
        );
        yield* gotoApp(browser, "/");
        const composer = composerOf(screen);
        yield* Effect.promise(() => expect(composer).toBeVisible());
        yield* Effect.promise(() =>
          expect(
            screen.getByText(/Welcome to Teak|Let's add your first card/i)
          ).toBeVisible()
        );
        const editor = yield* newNote({ browser, screen });
        yield* Effect.promise(() => editor.fill(rawMarkdown));
        yield* Effect.promise(() => screen.getByRole("button", "Save").click());
        const savedCard = browser
          .locator("main p")
          .filter({ hasText: marker })
          .first();
        yield* Effect.promise(() =>
          expect(savedCard).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() =>
          expect(savedCard).toContainText('<script>alert("xss")</script>')
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.promise(() =>
                    api.cards.search({ query: marker })
                  ).pipe(
                    Effect.map(
                      (value) =>
                        value.items.find((card) =>
                          card.content?.includes(marker)
                        )?.content
                    )
                  )
                ),
              { timeout: 30_000, interval: 1000 }
            )
            .toMatch(expectedMarkdown)
        );
        yield* Effect.promise(() =>
          screen.getByPlaceholder("Search everything").fill(marker)
        );
        yield* Effect.promise(() => browser.keyboard.press("Enter"));
        yield* Effect.promise(() => expect(savedCard).toBeVisible());
        yield* Effect.promise(() =>
          screen.getByRole("button", "Clear All", { exact: false }).click()
        );

        yield* Effect.promise(() =>
          api.cards.create({
            content: "https://example.com",
            tags: ["e2e"],
            source: "e2e",
          })
        );
        const text = yield* Effect.promise(() =>
          api.cards.create({
            content: marker,
            tags: ["e2e"],
            source: "e2e",
          })
        );
        yield* Effect.promise(() => api.cards.setFavorite(text.cardId, true));

        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByText(email, { exact: false })).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("progressbar", "Cards used")).toBeVisible()
        );
        const security = yield* openSecurity(surface);
        yield* Effect.promise(() =>
          expect(
            security.getByText("This device", { exact: false })
          ).toBeVisible()
        );
        const revokedKey = yield* generateApiKey(surface);
        yield* revokeVisibleKey(surface, revokedKey);
        expect(dialogTrap).toEqual([]);
      })
  );

  effectTest(
    "saving a color in the composer creates a palette card",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        expect(apiKey, "web-core API key from the journey").toMatch(
          /^teakapi_/
        );
        const hex = "#2050D0";

        yield* gotoApp(browser, "/");
        const editor = yield* newNote({ browser, screen });
        yield* Effect.promise(() => editor.fill(hex));
        yield* Effect.promise(() => screen.getByRole("button", "Save").click());
        yield* Effect.promise(() =>
          expect(screen.getByRole("main").getByText(hex).first()).toBeVisible()
        );

        const api = clientFor(apiKey);
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const result = yield* Effect.promise(() =>
                      api.cards.search({ type: "palette" })
                    );
                    return result.items.some((card) => card.content === hex);
                  })
                ),
              { timeout: 30_000, interval: 1000 }
            )
            .toBe(true)
        );
      })
  );
});

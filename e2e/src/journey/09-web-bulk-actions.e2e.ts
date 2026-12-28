import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { clientFor, createAccount } from "../helpers/app";
import {
  cardText,
  clearFilters,
  enterSearch,
  expectSearchToFilterCurrentView,
  markerFor,
  searchFor,
  searchForVisibleCard,
  showTrash,
} from "../helpers/library-search";
import { expect } from "../helpers/test";

effectTest(
  "web bulk actions, restore, and empty states stay coherent",
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const surface = { browser, screen };
      const { apiKey = "" } = yield* createAccount(surface, "web-bulk");
      const api = clientFor(apiKey);
      const marker = markerFor("bulk");
      yield* Effect.promise(() =>
        api.cards.create({
          content: `${marker} bulk-a`,
          source: "e2e",
        })
      );
      yield* Effect.promise(() =>
        api.cards.create({
          content: `${marker} bulk-b`,
          source: "e2e",
        })
      );
      yield* searchForVisibleCard(
        surface,
        `${marker} bulk`,
        `${marker} bulk-a`
      );
      yield* Effect.promise(() =>
        screen.getByText(`${marker} bulk-a`, { exact: false }).secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByText(`${marker} bulk-b`, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("2 cards selected", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Move to Trash").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Moved 2 cards to Trash", { exact: false })
        ).toBeVisible({
          timeout: 30_000,
        })
      );

      yield* Effect.promise(() =>
        api.cards.create({
          content: `${marker} restore-me`,
          source: "e2e",
        })
      );
      yield* searchForVisibleCard(
        surface,
        `${marker} restore-me`,
        `${marker} restore-me`
      );
      yield* Effect.promise(() =>
        screen.getByText(`${marker} restore-me`, { exact: false }).click()
      );
      const dialog = screen.getByRole("dialog");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Favorite").click()
      );
      const tagInput = dialog.getByRole("textbox", "Add a tag");
      yield* Effect.promise(() => tagInput.fill(`${marker}-tag`));
      yield* Effect.promise(() => tagInput.press("Enter"));
      yield* Effect.promise(() =>
        expect(
          dialog.getByRole("button", `Remove tag ${marker}-tag`)
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Move to Trash").click()
      );
      yield* Effect.promise(() => expect(dialog).not.toBeVisible());
      yield* showTrash(surface);
      yield* Effect.promise(() =>
        screen.getByText(`${marker} restore-me`, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Restore").click()
      );
      yield* Effect.promise(() => expect(dialog).not.toBeVisible());
      yield* searchForVisibleCard(
        surface,
        `${marker} restore-me`,
        `${marker} restore-me`
      );

      yield* Effect.promise(() =>
        screen.getByText(`${marker} restore-me`, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("dialog").getByRole("button", `${marker}-tag`).click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Remove tag ${marker}-tag`)
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(cardText(screen, `${marker} restore-me`)).toBeVisible()
      );
      yield* enterSearch(screen, "zzzz-no-match-tag-empty");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Remove tag ${marker}-tag`)
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(cardText(screen, `${marker} restore-me`)).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("main").getByText(/nothing found/i)
        ).toBeVisible()
      );
      yield* clearFilters(screen);

      yield* searchFor(surface, "zzzz-no-match-results");
      yield* Effect.promise(() =>
        expect(screen.getByText(/nothing found/i)).toBeVisible()
      );
      yield* clearFilters(screen);
      yield* Effect.promise(() =>
        expect(screen.getByPlaceholder("Search everything")).toHaveValue("")
      );
      yield* showTrash(surface);
      yield* expectSearchToFilterCurrentView(
        screen,
        `${marker} bulk-a`,
        `${marker} bulk-a`
      );
      yield* enterSearch(screen, "zzzz-no-match-trash-empty");
      yield* Effect.promise(() =>
        expect(screen.getByText(/nothing found/i)).toBeVisible()
      );
      yield* clearFilters(screen);
    })
);

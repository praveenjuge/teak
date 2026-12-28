import { Effect } from "effect";
import { gotoApp } from "./app";
import { expect, type Screen, type Surface } from "./test";

export const enterSearch = Effect.fnUntraced(function* (
  screen: Screen,
  query: string
) {
  const search = screen.getByRole("combobox");
  yield* Effect.promise(() => search.fill(query));
  yield* Effect.promise(() => search.press("Tab"));
});

export const searchFor = Effect.fnUntraced(function* (
  { browser, screen }: Surface,
  query: string
) {
  yield* gotoApp(browser, "/");
  yield* enterSearch(screen, query);
});

export const cardText = (screen: Screen, text: string | RegExp) =>
  screen.getByRole("main").getByText(text, { exact: false }).first();

export const expectSearchToFilterCurrentView = Effect.fnUntraced(function* (
  screen: Screen,
  query: string,
  visibleText: string | RegExp
) {
  const target = cardText(screen, visibleText);
  const missingQuery = `zzzz-no-match-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2)}`;
  yield* Effect.promise(() => expect(target).toBeVisible({ timeout: 30_000 }));
  yield* enterSearch(screen, missingQuery);
  yield* Effect.promise(() => expect(target).not.toBeVisible());
  yield* Effect.promise(() =>
    expect(screen.getByRole("main").getByText(/nothing found/i)).toBeVisible()
  );
  yield* enterSearch(screen, query);
  yield* Effect.promise(() => expect(target).toBeVisible());
});

export const searchForVisibleCard = Effect.fnUntraced(function* (
  surface: Surface,
  query: string,
  visibleText: string | RegExp
) {
  yield* gotoApp(surface.browser, "/");
  yield* expectSearchToFilterCurrentView(surface.screen, query, visibleText);
});

export const clearFilters = (screen: Screen) =>
  Effect.promise(() =>
    screen
      .getByRole("button", /Clear (All|filters)/i)
      .first()
      .click()
  );

export const showTrash = Effect.fnUntraced(function* ({
  browser,
  screen,
}: Surface) {
  yield* gotoApp(browser, "/");
  const search = screen.getByRole("combobox");
  yield* Effect.promise(() => search.fill("trash"));
  yield* Effect.promise(() => search.press("Enter"));
  yield* Effect.promise(() =>
    expect(screen.getByPlaceholder("Search Trash")).toBeVisible()
  );
  yield* Effect.promise(() =>
    expect(screen.getByRole("link", "Trash")).toHaveAttribute(
      "aria-current",
      "page"
    )
  );
});

export const markerFor = (scope: string) =>
  `e2e-surface-${scope}-${Date.now().toString(36)}`;

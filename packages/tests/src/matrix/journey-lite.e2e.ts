import {
  clientFor,
  createAccount,
  fillAndSubmitTextCard,
  gotoApp,
} from "../helpers/app";
import { expect, test } from "../helpers/test";

test("signup, create, and search", { timeout: 180_000 }, async ({
  browser,
  screen,
}) => {
  const surface = { browser, screen };
  // Each engine signs up through the hosted pages.
  const account = await createAccount(surface, "matrix", {
    hostedSignIn: true,
  });
  const marker = `matrix-${Date.now()}`;
  await gotoApp(browser, "/");
  // The card's text, not its button's name, which repeats it.
  await expect(
    screen
      .getByRole("main")
      .getByText("Welcome to Teak, a home for everything that inspires you", {
        exact: false,
      })
      .first()
  ).toBeVisible();
  await fillAndSubmitTextCard(surface, marker);
  const api = clientFor(account.apiKey ?? "");
  await expect
    .poll(
      async () =>
        (await api.cards.search({ query: marker })).items.some(
          (card) => card.content === marker
        ),
      { timeout: 30_000, interval: 1000 }
    )
    .toBe(true);
  const savedCard = screen.getByRole("main").getByText(marker).first();
  await expect(savedCard).toBeVisible();
  const search = screen.getByPlaceholder("Search everything");
  // A phone-sized window folds the search box behind the header's Search
  // button.
  if (!(await search.isVisible())) {
    await screen.getByRole("button", "Search").click();
  }
  await search.fill(`${marker}-missing`);
  await expect(savedCard).toBeHidden();
  await expect(screen.getByText(/nothing found/i)).toBeVisible();
  await search.fill(marker);
  await expect(savedCard).toBeVisible();
});

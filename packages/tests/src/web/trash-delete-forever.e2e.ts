import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("cards selected in Trash are deleted forever after a confirmation", async ({
  browser,
  screen,
  library,
}) => {
  const marker = `forever${Date.now().toString(36)}`;
  const first = await library.create(`${marker} first`);
  const second = await library.create(`${marker} second`);
  await library.client.cards.bulk(
    "delete",
    [first, second].map((cardId) => ({ cardId }))
  );

  await gotoApp(browser, `/trash?q=${marker}`);
  const main = screen.getByRole("main");
  await expect(
    main.getByText("Cards in Trash are deleted forever after 30 days.")
  ).toBeVisible({ timeout: 30_000 });
  const firstCard = main.getByText(`${marker} first`, { exact: false });
  const secondCard = main.getByText(`${marker} second`, { exact: false });
  await expect(firstCard).toBeVisible();
  await expect(secondCard).toBeVisible();

  await firstCard.click();
  const cardDialog = screen.getByRole("dialog");
  const remove = cardDialog.getByRole("button", "Delete forever");
  await remove.click();
  const nested = screen.getByRole("alertdialog", "Delete this card forever?");
  await expect(nested.getByRole("button", "Cancel")).toBeFocused();
  await browser.keyboard.press("Escape");
  await expect(nested).toBeHidden();
  await expect(remove).toBeFocused();
  await browser.keyboard.press("Escape");
  await expect(cardDialog).toBeHidden();

  await firstCard.secondaryTap();
  await screen.getByRole("menuitem", "Select", { exact: false }).click();
  await secondCard.click();
  await expect(screen.getByText("2 cards selected")).toBeVisible();
  await expect(screen.getByRole("button", "Restore")).toBeVisible();

  await screen.getByRole("button", "Delete forever").click();
  const confirm = screen.getByRole("alertdialog", "Delete 2 cards forever?");
  await expect(
    confirm.getByText(
      "This permanently deletes 2 cards and their files. This can’t be undone."
    )
  ).toBeVisible();
  await confirm.getByRole("button", "Cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(screen.getByText("2 cards selected")).toBeVisible();

  await screen.getByRole("button", "Delete forever").click();
  await screen
    .getByRole("alertdialog", "Delete 2 cards forever?")
    .getByRole("button", "Delete forever")
    .click();
  await expect(screen.getByText("2 cards permanently deleted")).toBeVisible({
    timeout: 30_000,
  });
  await expect(firstCard).toHaveCount(0);
  await expect(secondCard).toHaveCount(0);
  for (const id of [first, second]) {
    const missing = await library.client.cards.get(id).then(
      () => null,
      (error: { code?: string }) => error.code
    );
    expect(missing).toBe("NOT_FOUND");
  }
});

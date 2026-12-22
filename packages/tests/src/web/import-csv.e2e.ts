import type { Screen } from "e2e";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const FIXTURES = "src/web/import-fixtures";

const importCsv = Effect.fnUntraced(function* (
  browser: Browser,
  screen: Screen,
  fileName: string
) {
  yield* gotoApp(browser, "/settings/data");
  const panel = screen.getByRole("region", "Import");
  yield* Effect.promise(() => expect(panel).toBeVisible({ timeout: 30_000 }));
  yield* Effect.promise(() =>
    panel.getByRole("combobox", "Import from").click()
  );
  yield* Effect.promise(() => screen.getByRole("option", "CSV file").click());
  yield* Effect.promise(() =>
    expect(
      panel.getByText(
        "A CSV with a header row. Teak reads url, title, tags, folder, note and created columns.",
        { exact: false }
      )
    ).toBeVisible()
  );
  yield* Effect.promise(() =>
    browser
      .locator('input[type="file"][accept=".csv"]')
      .setInputFiles(`${FIXTURES}/${fileName}`)
  );
  yield* Effect.promise(() => expect(panel.getByText(fileName)).toBeVisible());
  yield* Effect.promise(() =>
    panel.getByRole("button", "Start import").click()
  );
  return panel;
});

describe("Importing a CSV file", () => {
  test("imports every row of a CSV as a link with its title, tags, folder, note and date", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const panel = yield* importCsv(browser, screen, "full.csv");
        yield* Effect.promise(() =>
          expect(
            panel.getByText("Last import: 4 created, 0 skipped", {
              exact: false,
            })
          ).toBeVisible({ timeout: 120_000 })
        );

        const imported = (yield* Effect.promise(() =>
          library.client.cards.list({
            include: "content,metadata",
            limit: 100,
          })
        )).items.filter((card) =>
          card.url?.startsWith("https://example.com/full/")
        );
        const first = imported.find(
          (card) => card.url === "https://example.com/full/one"
        );
        expect(imported).toHaveLength(4);
        expect(first?.content).toBe("First link");
        expect(first?.tags).toEqual(["design", "type"]);
        expect(first?.notes).toBe("A note");
        expect(first?.createdAt).toBe(Date.parse("2024-05-01"));

        const folders = (yield* Effect.promise(() =>
          library.client.folders.list()
        )).items;
        expect(folders.map((folder) => folder.name)).toEqual(
          expect.arrayContaining(["Work / Design", "Reading"])
        );
      })
    ));

  test("a CSV without a url column stops with a message saying how to fix it", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const panel = yield* importCsv(browser, screen, "no-url.csv");
        yield* Effect.promise(() =>
          expect(panel.getByText("Import stopped")).toBeVisible({
            timeout: 120_000,
          })
        );
        yield* Effect.promise(() =>
          expect(
            panel.getByText(
              "This CSV has no url column. Add a header row with a url (or link) column."
            )
          ).toBeVisible()
        );
      })
    ));
});

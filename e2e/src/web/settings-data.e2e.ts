import { Effect } from "effect";
import { until } from "../effect";
import { runSpec } from "../effect/suite";
import { answer, hold, pretend, refuse } from "../helpers/answers";
import { gotoApp, pickImportSource } from "../helpers/app";
import { type Browser, describe, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

const HOUR = 60 * 60 * 1000;
const CSV = "url,title\nhttps://example.com/data/one,One\n";
/** On disk, as resuming an upload checks the file's date too. */
const FOUR_LINKS = "src/web/import-fixtures/full.csv";
const file = (name: string, text: string) => ({
  buffer: Buffer.from(text),
  mimeType: "text/csv",
  name,
});
const chosen = file("links.csv", CSV);

const openImport = Effect.fnUntraced(function* (
  browser: Browser,
  screen: Screen
) {
  yield* gotoApp(browser, "/settings/data");
  const panel = screen.getByRole("region", "Import");
  const button = (name: string) => panel.getByRole("button", name);
  const dialog = yield* pickImportSource(screen, "CSV file");
  return {
    button,
    /** What the import dialog asks once a file is chosen. */
    confirm: (name: string) => dialog.getByRole("button", name),
    dialog,
    choose: (picked: typeof chosen | string) =>
      Effect.promise(() =>
        browser.locator('input[type="file"]').setInputFiles(picked)
      ),
    panel,
  };
});

describe("Settings: import and export", () => {
  test("an export that can't start can be tried again, and a spent week counts down", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* refuse(browser, "POST", "/v1/exports");
        yield* Effect.promise(() => browser.clock.install());
        yield* gotoApp(browser, "/settings/data");
        const panel = screen.getByRole("region", "Export");
        const start = panel.getByRole("button", "Start export");
        yield* Effect.promise(() => start.click());
        yield* Effect.promise(() =>
          expect(screen.getByText("Could not start export.")).toBeVisible()
        );
        yield* Effect.promise(() => expect(start).toBeEnabled());

        yield* answer(browser, "GET", "/v1/exports/latest", () => ({
          canStartNew: false,
          job: null,
          nextAvailableAt: Date.now() + 2.5 * HOUR,
        }));
        yield* gotoApp(browser, "/settings/data");
        yield* Effect.promise(() =>
          expect(panel.getByRole("button", /^Available in 2h/)).toBeDisabled()
        );
      })
    ));

  test("a double-click on Start export doesn't cancel it", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        // The local stack's exports end too soon to be cancelled.
        let running = false;
        yield* answer(browser, "GET", "/v1/exports/latest", (body) =>
          running
            ? {
                canStartNew: false,
                job: {
                  createdAt: 1,
                  downloadUrl: null,
                  id: "export_1",
                  status: "running",
                  updatedAt: 1,
                },
                nextAvailableAt: null,
              }
            : body
        );
        yield* Effect.promise(() =>
          browser.route({ method: "POST", url: "**/v1/exports" }, (route) => {
            running = true;
            return route.fulfill({ json: { id: "export_1" }, status: 202 });
          })
        );
        const cancels = yield* pretend(
          browser,
          "POST",
          "/v1/exports/*/cancel",
          { json: null }
        );
        yield* Effect.promise(() => browser.clock.install());
        yield* gotoApp(browser, "/settings/data");
        const panel = screen.getByRole("region", "Export");
        const start = panel.getByRole("button", "Start export");
        yield* Effect.promise(() => expect(start).toBeEnabled());
        yield* Effect.promise(() => browser.clock.pauseAt(Date.now() + 1000));
        // The page draws on timers, so its clock moves on a little at a time.
        const soon = (what: string, done: () => Promise<boolean>) =>
          until(
            what,
            Effect.promise(() => browser.clock.runFor(20)).pipe(
              Effect.andThen(Effect.promise(done))
            ),
            (happened) => happened
          );
        yield* Effect.promise(() => start.dblclick());
        // "Cancel export" takes its place under the pointer.
        const cancel = panel.getByRole("button", "Cancel export");
        yield* soon("Cancel export", () => cancel.isVisible());
        yield* Effect.promise(() => cancel.click());
        yield* Effect.promise(() => browser.clock.runFor(100));
        expect(cancels).toHaveLength(0);
        yield* Effect.promise(() => browser.clock.runFor(1000));
        yield* Effect.promise(() => cancel.click());
        yield* soon("the export to be cancelled", () =>
          Promise.resolve(cancels.length === 1)
        );
      })
    ));

  test("a failed import says why and lists what it couldn't save", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* pretend(browser, "GET", "/v1/imports/latest", {
          json: {
            import: {
              createdCount: 0,
              failedCount: 1,
              failureClass: "too_many_items",
              id: "import_1",
              mode: "bookmarks",
              parsedCount: 0,
              phase: "Import failed",
              processedCount: 0,
              reportAvailable: true,
              skippedCount: 0,
              status: "failed",
              updatedAt: Date.now(),
            },
          },
        });
        yield* pretend(browser, "GET", "/v1/imports/*/failures*", {
          json: {
            items: [{ item: "https://a.example", reason: "Not a web address" }],
          },
        });
        yield* gotoApp(browser, "/settings/data");
        const panel = screen.getByRole("region", "Import");
        for (const text of [
          "This file has more than 10,000 items.",
          "https://a.example",
          "Not a web address",
        ]) {
          yield* Effect.promise(() =>
            expect(panel.getByText(text, { exact: false })).toBeVisible()
          );
        }
        yield* Effect.promise(() =>
          expect(panel.getByRole("button", "Copy error report")).toBeVisible()
        );
      })
    ));

  test("a file waits for confirmation, and one of the wrong kind is refused", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { choose, confirm, dialog } = yield* openImport(browser, screen);
        yield* choose(file("photo.png", "x"));
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Choose a .csv file from CSV file.")
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(confirm("Start import")).toHaveCount(0)
        );
        // The same file can be chosen again after Cancel.
        for (const _attempt of [1, 2]) {
          yield* choose(chosen);
          yield* Effect.promise(() =>
            expect(dialog.getByText("links.csv")).toBeVisible()
          );
          yield* Effect.promise(() => confirm("Cancel").click());
          yield* Effect.promise(() =>
            expect(dialog.getByText("links.csv")).toHaveCount(0)
          );
        }
        yield* pickImportSource(screen, "CSV file");
        yield* Effect.promise(() =>
          browser.evaluate((text) => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File([text], "dropped.csv"));
            const target = [...document.querySelectorAll("button")].find(
              ({ textContent }) => textContent === "Choose file"
            );
            for (const type of ["dragenter", "dragover", "drop"]) {
              target?.dispatchEvent(
                new DragEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer,
                })
              );
            }
            return null;
          }, CSV)
        );
        yield* Effect.promise(() =>
          expect(dialog.getByText("dropped.csv")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(confirm("Start import")).toBeVisible()
        );
      })
    ));

  test("an import can be cancelled before the page has heard of it", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* answer(browser, "GET", "/v1/imports/latest", () => ({
          import: null,
        }));
        const parts = yield* hold(browser, "PUT", "/**");
        const created = yield* hold(browser, "POST", "/v1/imports");
        const { button, choose, confirm } = yield* openImport(browser, screen);
        const cancel = Effect.fnUntraced(function* (meanwhile: () => void) {
          const cancelled = browser.waitForResponse("**/v1/imports/*/cancel");
          yield* Effect.promise(() => button("Cancel import").click());
          meanwhile();
          const response = yield* Effect.promise(() => cancelled);
          expect(response.status).toBe(200);
          yield* Effect.promise(() =>
            expect(button("Start import")).toBeVisible()
          );
        });
        const start = Effect.gen(function* () {
          yield* choose(chosen);
          yield* Effect.promise(() => confirm("Start import").click());
          yield* Effect.promise(() =>
            expect.poll(() => created.waiting.length).toBe(1)
          );
        });
        // While its file is on the way.
        yield* start;
        created.send();
        yield* Effect.promise(() =>
          expect.poll(() => parts.waiting.length).toBe(1)
        );
        yield* cancel(() => undefined);
        parts.send();
        // Before the backend has even answered.
        yield* start;
        yield* cancel(created.send);
      })
    ));

  test("an upload carries on in another page, can be cancelled, and resumes after a reload", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { send, waiting } = yield* hold(browser, "PUT", "/**");
        const { button, choose, confirm, panel } = yield* openImport(
          browser,
          screen
        );
        const start = Effect.gen(function* () {
          yield* choose(FOUR_LINKS);
          yield* Effect.promise(() => confirm("Start import").click());
          yield* Effect.promise(() =>
            expect.poll(() => waiting.length).toBe(1)
          );
        });
        yield* start;
        const cancelled = browser.waitForResponse("**/v1/imports/*/cancel");
        yield* Effect.promise(() => button("Cancel import").click());
        yield* Effect.promise(() => cancelled);
        yield* Effect.promise(() =>
          expect(button("Start import")).toBeVisible()
        );
        send();

        yield* start;
        const pages = screen.getByRole("navigation", "Settings pages");
        yield* Effect.promise(() =>
          pages.getByRole("link", "Appearance").click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("group", "Theme")).toBeVisible()
        );
        yield* Effect.promise(() =>
          pages.getByRole("link", "Import & export").click()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText("0%")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(panel.getByText("Upload interrupted")).toHaveCount(0)
        );

        // A reload loses the file, so it asks for it again.
        yield* gotoApp(browser, "/settings/data");
        send();
        yield* Effect.promise(() =>
          expect(panel.getByText("Upload interrupted")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            panel.getByText("Choose the same CSV file to resume", {
              exact: false,
            })
          ).toBeVisible()
        );
        yield* choose(FOUR_LINKS);
        yield* Effect.promise(() => confirm("Resume upload").click());
        yield* Effect.promise(() => expect.poll(() => waiting.length).toBe(1));
        send();
        yield* Effect.promise(() =>
          expect(
            panel.getByText("Last import: 4 created", { exact: false })
          ).toBeVisible({
            timeout: 60_000,
          })
        );
      })
    ));
});

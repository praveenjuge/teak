import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const REPO = "Qualifier repo on the site";
const NOTES = "Qualifier notes on the www host";
const ELSEWHERE = "Qualifier link elsewhere";
const FILED = "Qualifier text in a folder";

test("suggestions turn qualifiers into chips that survive a reload", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const create = Effect.fnUntraced(function* (
        content: string,
        title: string,
        extra: { tags?: string[]; type?: "link" | "text"; url?: string } = {}
      ) {
        const id = yield* library.create(extra.url ?? content, {
          cardType: extra.type ?? "text",
          ...(extra.url ? { url: extra.url } : {}),
          ...(extra.tags ? { tags: extra.tags } : {}),
        });
        if (extra.type === "link") {
          yield* Effect.promise(() =>
            library.client.cards.update(id, { metadataTitle: title })
          );
        }
        return id;
      });
      yield* create(REPO, REPO, {
        type: "link",
        url: "https://qualifiers.example/repo",
        tags: ["Qualified"],
      });
      yield* create(NOTES, NOTES, {
        type: "link",
        url: "https://WWW.qualifiers.example/notes",
      });
      yield* create(ELSEWHERE, ELSEWHERE, {
        type: "link",
        url: "https://elsewhere.example/page",
        tags: ["qualified"],
      });
      const filed = yield* create(FILED, FILED);
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({
          name: "Qualifier shelf",
        })
      );
      yield* Effect.promise(() =>
        library.client.cards.update(filed, { folderIds: [folder.id] })
      );

      const card = (title: string) =>
        screen.getByRole("button", `: ${title}`, { exact: false });

      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() =>
        expect(card(REPO)).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() => search.fill("si"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "site:", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => search.press("ArrowDown"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() => expect(search).toHaveValue("site:"));
      yield* Effect.promise(() => search.pressSequentially("qualif"));
      yield* Effect.promise(() =>
        screen
          .getByRole("option", "qualifiers.example", { exact: false })
          .click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove site qualifiers.example")
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(search).toHaveValue(""));
      yield* Effect.promise(() => expect(card(REPO)).toBeVisible());
      yield* Effect.promise(() => expect(card(NOTES)).toBeVisible());
      yield* Effect.promise(() => expect(card(ELSEWHERE)).not.toBeVisible());
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(/q=site%3Aqualifiers\.example(&|$)/)
      );

      yield* Effect.promise(() => search.fill("tag:qualified"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove tag qualified")).toBeVisible()
      );
      yield* Effect.promise(() => expect(card(REPO)).toBeVisible());
      yield* Effect.promise(() => expect(card(NOTES)).not.toBeVisible());

      yield* Effect.promise(() => search.fill("tag:qual"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("listbox")).toBeVisible()
      );
      yield* Effect.promise(() => search.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("listbox")).not.toBeVisible()
      );
      yield* Effect.promise(() => expect(search).toHaveValue("tag:qual"));
      yield* Effect.promise(() => search.fill(""));
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => browser.url()).pipe(
                Effect.map((value) => new URL(value).searchParams.get("q"))
              )
            )
          )
          .toBe("site:qualifiers.example tag:qualified")
      );

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove site qualifiers.example")
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove tag qualified")).toBeVisible()
      );
      yield* Effect.promise(() => expect(card(REPO)).toBeVisible());

      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove site qualifiers.example").click()
      );
      yield* Effect.promise(() => expect(card(ELSEWHERE)).toBeVisible());
      yield* Effect.promise(() => expect(card(REPO)).toBeVisible());
      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove tag qualified").click()
      );

      yield* Effect.promise(() => search.fill('folder:"qualifier sh'));
      yield* Effect.promise(() =>
        screen.getByRole("option", "Qualifier shelf", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove folder Qualifier shelf")
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(card(FILED)).toBeVisible());
      yield* Effect.promise(() => expect(card(REPO)).not.toBeVisible());
      yield* Effect.promise(() => search.fill("folder:nowhere"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(
          screen.getByText("No folder named nowhere", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(card(FILED)).not.toBeVisible());
    })
  ));

test("text: is a chip that survives a reload and matches only image text", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("A note about the total due on invoice 4411");

      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill("te"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "text:", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => search.fill('text:"total due"'));
      yield* Effect.promise(() => search.press("Enter"));
      const chip = screen.getByRole("button", "Remove text in image total due");
      yield* Effect.promise(() => expect(chip).toBeVisible());
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(/q=text%3A%22total(\+|%20)due%22/)
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(/nothing found/i)).toBeVisible()
      );

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(chip).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => chip.click());
      yield* Effect.promise(() => search.fill("total due"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", ": A note about the total due", {
            exact: false,
          })
        ).toBeVisible({ timeout: 30_000 })
      );
    })
  ));

test("on a phone, a search chip gets the room its placeholder had", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      const term = "phonechipsearch";
      const measure = () =>
        Effect.promise(() =>
          browser.evaluate((label: string) => {
            const chip = document.querySelector(
              `button[aria-label="Remove ${label}"]`
            );
            const text = [...(chip?.querySelectorAll("span") ?? [])].find(
              (span) => span.textContent === label
            );
            const input = document.querySelector<HTMLInputElement>(
              'input[role="combobox"]'
            );
            if (!(chip && text && input)) {
              return null;
            }
            return {
              chipRight: chip.getBoundingClientRect().right,
              inputLeft: input.getBoundingClientRect().left,
              shown: text.clientWidth,
              full: text.scrollWidth,
              placeholderAlpha:
                getComputedStyle(input, "::placeholder")
                  .color.match(/[\d.]+/g)
                  ?.map(Number)[3] ?? 1,
            };
          }, term)
        );

      yield* Effect.promise(() =>
        browser.setViewport({ width: 390, height: 844 })
      );
      yield* gotoApp(browser, `/?q=${term}`);
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", `Remove ${term}`)).toBeVisible({
          timeout: 60_000,
        })
      );
      const phone = yield* measure();
      expect(phone?.shown ?? 0).toBeGreaterThan((phone?.full ?? 0) / 2);
      expect(phone?.chipRight ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
        (phone?.inputLeft ?? 0) + 1
      );
      expect(phone?.placeholderAlpha).toBe(0);

      yield* Effect.promise(() =>
        browser.setViewport({ width: 1440, height: 900 })
      );
      const desktop = yield* measure();
      expect(desktop?.shown).toBe(desktop?.full);
      expect(desktop?.placeholderAlpha).not.toBe(0);
    })
  ));

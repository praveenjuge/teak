import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

test("-, OR and parentheses narrow the grid, suggest, and survive a reload", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const tag = generateTestContent("ops").toLowerCase().replace(/\W+/g, "-");
      const create = (content: string, tags: string[]) =>
        library.create(content, { tags: [tag, ...tags] });
      const PLAIN = "Operator design notes";
      const FIGMA = "Operator design in Figma";
      const FONTS = "Operator font pairing";
      const TYPE = "Operator type specimen";
      const OTHER = "Operator color study";
      yield* create(PLAIN, []);
      yield* create(FIGMA, []);
      yield* create(FONTS, ["fonts"]);
      yield* create(TYPE, ["type"]);
      yield* create(OTHER, ["color"]);

      const card = (title: string) =>
        screen.getByRole("button", `: ${title}`, { exact: false });
      const shows = Effect.fnUntraced(function* (
        visible: string[],
        hidden: string[]
      ) {
        for (const title of visible) {
          yield* Effect.promise(() => expect(card(title)).toBeVisible());
        }
        for (const title of hidden) {
          yield* Effect.promise(() => expect(card(title)).not.toBeVisible());
        }
      });

      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill(`#${tag} design -figma`));
      yield* Effect.promise(() =>
        expect(card(PLAIN)).toBeVisible({ timeout: 30_000 })
      );
      yield* shows([PLAIN], [FIGMA, FONTS]);
      yield* Effect.promise(() => expect(browser).toHaveURL(/q=[^&]*-figma/));

      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove excluding figma")
        ).toBeVisible()
      );
      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove excluding figma")
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* shows([PLAIN], [FIGMA]);
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove design")).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove excluding figma").click()
      );
      yield* shows([PLAIN, FIGMA], [FONTS]);
      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove design").click()
      );
      yield* shows([PLAIN, FIGMA, FONTS], []);
      yield* Effect.promise(() => search.fill(""));

      yield* Effect.promise(() => search.fill("-"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "Leave out cards with a tag", {
            exact: false,
          })
        ).toBeVisible()
      );
      yield* Effect.promise(() => search.press("ArrowDown"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() => expect(search).toHaveValue("-tag:"));
      yield* Effect.promise(() => search.pressSequentially("font"));
      yield* Effect.promise(() =>
        screen.getByRole("option", "fonts", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove excluding tag fonts")
        ).toBeVisible()
      );
      yield* shows([PLAIN, TYPE, OTHER], [FONTS]);
      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove excluding tag fonts").click()
      );

      yield* Effect.promise(() => search.fill("tag:fonts O"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("option", "Either side matches", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => search.fill("tag:fonts OR tag:type"));
      yield* shows([FONTS, TYPE], [PLAIN, OTHER]);
      yield* Effect.promise(() => search.fill("-(tag:fonts OR tag:type)"));
      yield* shows([PLAIN, FIGMA, OTHER], [FONTS, TYPE]);
      yield* Effect.promise(() => search.fill("(tag:fonts OR design) -figma"));
      yield* shows([FONTS, PLAIN], [FIGMA, TYPE, OTHER]);
    })
  ));

test("a smart folder's OR and a typed exclusion intersect", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const tag = generateTestContent("opsfolder")
        .toLowerCase()
        .replace(/\W+/g, "-");
      yield* library.createMany(
        (
          [
            ["Folder font pairing", ["fonts"]],
            ["Folder type specimen", ["type"]],
            ["Folder color study", ["color"]],
          ] as const
        ).map(([content, tags]) => ({
          cardType: "text" as const,
          content,
          tags: [tag, ...tags],
        }))
      );
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({
          name: `Fonts or type ${tag}`,
          kind: "smart",
          query: `#${tag} (tag:fonts OR tag:type)`,
        })
      );
      expect(folder.query).toBe(`tag:${tag} (tag:fonts OR tag:type)`);

      const card = (title: string) =>
        screen.getByRole("button", `: ${title}`, { exact: false });
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        screen.getByRole("link", folder.name).click()
      );
      yield* Effect.promise(() =>
        expect(card("Folder font pairing")).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(card("Folder type specimen")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(card("Folder color study")).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole(
            "list",
            `Search: tag:${tag} (tag:fonts OR tag:type)`,
            {
              exact: true,
            }
          )
        ).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("combobox").fill("-tag:fonts")
      );
      yield* Effect.promise(() =>
        expect(card("Folder font pairing")).not.toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(card("Folder type specimen")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(card("Folder color study")).not.toBeVisible()
      );
    })
  ));

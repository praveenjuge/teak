import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("View sorts by title, last edit and last opened, by link and by menu", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids: Record<string, string> = {};
      for (const name of ["banana", "cherry", "apple"]) {
        ids[name] = yield* library.create(`${name} sortcheck`);
      }
      yield* library.waitForProcessing(library.ids);
      const order = () =>
        browser.evaluate(() =>
          [...document.querySelectorAll("[data-card-id]")]
            .map((card) => /(\w+) sortcheck/.exec(card.textContent ?? "")?.[1])
            .filter(Boolean)
            .join(",")
        );

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect.poll(order).toBe("apple,cherry,banana")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "View", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Title A–Z").click()
      );
      yield* Effect.promise(() =>
        expect.poll(order).toBe("apple,banana,cherry")
      );

      yield* gotoApp(browser, "/?sort=title");
      yield* Effect.promise(() =>
        expect.poll(order).toBe("apple,banana,cherry")
      );

      yield* Effect.promise(() =>
        library.client.cards.update(ids.banana as string, {
          notes: "Edited last",
        })
      );
      yield* gotoApp(browser, "/?sort=updated");
      yield* Effect.promise(() => expect.poll(order).toMatch(/^banana,/));

      yield* library.open(ids.cherry as string);
      yield* Effect.promise(() => browser.goto(appPath("/?sort=opened")));
      yield* Effect.promise(() => expect.poll(order).toMatch(/^cherry,/));
    })
  ));

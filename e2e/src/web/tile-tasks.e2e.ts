import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

test("a note's tasks are ticked from its tile, without opening the note", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = generateTestContent("Tile tasks");
      const id = yield* library.create(
        `${marker}\n\n- [ ] Oat milk\n- [ ] Lemons\n- [ ] Rye bread`
      );
      yield* gotoApp(browser, "/");
      const tile = browser.locator(
        `[data-card-shell]:has([data-card-id="${id}"])`
      );
      const boxes = tile.getByRole("checkbox");
      const box = (name: string) => tile.getByRole("checkbox", name);
      yield* Effect.promise(() => expect(boxes).toHaveCount(3));

      // One right after the other: the second lands on its own task although
      // the first moved every line above it.
      yield* Effect.promise(() => box("Oat milk").click());
      yield* Effect.promise(() => box("Lemons").click());
      const ticked = `${marker}\n\n- [ ] Rye bread\n- [x] Lemons\n- [x] Oat milk`;
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)), { timeout: 15_000 })
          .toBe(ticked)
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toHaveCount(0)
      );

      yield* reloadApp(browser);
      for (const [name, checked] of [
        ["Oat milk", "true"],
        ["Lemons", "true"],
        ["Rye bread", "false"],
      ] as const) {
        yield* Effect.promise(() =>
          expect(box(name)).toHaveAttribute("aria-checked", checked)
        );
      }

      yield* Effect.promise(() => box("Oat milk").click());
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)), { timeout: 15_000 })
          .toBe(`${marker}\n\n- [ ] Rye bread\n- [ ] Oat milk\n- [x] Lemons`)
      );

      // From the keyboard: each number is a task's place on the tile.
      yield* Effect.promise(() =>
        browser.locator(`[data-card-id="${id}"]`).press("2")
      );
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)), { timeout: 15_000 })
          .toBe(`${marker}\n\n- [ ] Rye bread\n- [x] Oat milk\n- [x] Lemons`)
      );

      yield* Effect.promise(() => tile.getByText("Rye bread").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeVisible()
      );
    })
  ));

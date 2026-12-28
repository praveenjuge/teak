import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { FolderMenu } = await import("../FolderMenu");
let root: Page;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.innerHTML = "";
    })
  )
);
const show = Effect.fnUntraced(function* (smart: boolean) {
  const edit = mock((_query: boolean) => undefined);
  const color = mock((_value: string | null) => undefined);
  const menu = (open: boolean) =>
    draw(
      FolderMenu,
      {
        color: "blue",
        label: "More for Reading",
        mobile: false,
        open,
        smart,
      },
      (event) => {
        if (event._tag === "Toggled") {
          root.show(menu(event.open));
        } else if (event._tag === "PickedEdit") {
          edit(event.focusQuery);
        } else if (event._tag === "PickedColor") {
          color(event.color);
        }
      }
    );
  root = openPage(document.body.appendChild(document.createElement("div")));
  yield* act(() => root.show(menu(true)));
  return { edit, color };
});
const rows = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));
it.live("a smart folder opens its saved search separately from renaming", () =>
  Effect.gen(function* () {
    const { edit } = yield* show(true);
    expect(rows()).toHaveLength(4);
    yield* act(() => rows()[1].click());
    expect(edit).toHaveBeenCalledWith(true);
  })
);
it.live(
  "the color submenu marks the current color and clears it with None",
  () =>
    Effect.gen(function* () {
      const { color } = yield* show(false);
      expect(rows()).toHaveLength(3);
      yield* act(() => rows()[1].click());
      const options = Array.from(
        document.querySelectorAll<HTMLElement>("[role=menuitemradio]")
      );
      expect(
        options.find((item) => item.getAttribute("aria-checked") === "true")
          ?.textContent
      ).toBe("Blue");
      yield* act(() => options[0].click());
      expect(color).toHaveBeenCalledWith(null);
    })
);

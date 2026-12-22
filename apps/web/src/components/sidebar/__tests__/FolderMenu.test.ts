import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { FolderMenu } = await import("../FolderMenu");
let root: Page;
afterEach(async () => {
  await act(() => root.close());
  document.body.innerHTML = "";
});
async function show(smart: boolean) {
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
  await act(() => root.show(menu(true)));
  return { edit, color };
}
const rows = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]"));
test("a smart folder opens its saved search separately from renaming", async () => {
  const { edit } = await show(true);
  expect(rows()).toHaveLength(4);
  await act(() => rows()[1].click());
  expect(edit).toHaveBeenCalledWith(true);
});
test("the color submenu marks the current color and clears it with None", async () => {
  const { color } = await show(false);
  expect(rows()).toHaveLength(3);
  await act(() => rows()[1].click());
  const options = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitemradio]")
  );
  expect(
    options.find((item) => item.getAttribute("aria-checked") === "true")
      ?.textContent
  ).toBe("Blue");
  await act(() => options[0].click());
  expect(color).toHaveBeenCalledWith(null);
});

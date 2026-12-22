import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { FolderMenu } = await import("../FolderMenu");
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
});
async function show(smart: boolean) {
  const edit = mock((_query: boolean) => undefined);
  const color = mock((_value: string | null) => undefined);
  function Host() {
    const [open, setOpen] = useState(true);
    return (
      <EffectView
        component={FolderMenu}
        onEmit={(event) => {
          if (event._tag === "Toggled") {
            setOpen(event.open);
          } else if (event._tag === "PickedEdit") {
            edit(event.focusQuery);
          } else if (event._tag === "PickedColor") {
            color(event.color);
          }
        }}
        props={{
          color: "blue",
          label: "More for Reading",
          mobile: false,
          open,
          smart,
        }}
      />
    );
  }
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() => root.render(<Host />));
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

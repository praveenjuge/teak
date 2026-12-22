import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { BulkActionBar } = await import("../BulkActionBar");
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
});
const plain = {
  addToFolder: null as { id: string; name: string } | null,
  allFavorited: false,
  busy: false,
  count: 2,
  folder: null,
  view: "library" as "archive" | "library" | "trash",
};
async function show(props: Partial<typeof plain> = {}) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const onAction = mock((_action: string) => undefined);
  const onCancel = mock(() => undefined);
  await act(() =>
    root.render(
      <EffectView
        component={BulkActionBar}
        onEmit={(event) =>
          event._tag === "Acted" ? onAction(event.action) : onCancel()
        }
        props={{ ...plain, ...props }}
      />
    )
  );
  return { onAction, onCancel };
}
test("F in an all-favorite selection runs Unfavorite once and closes the menu", async () => {
  const { onAction } = await show({ allFavorited: true });
  const trigger = document.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]'
  )!;
  await act(() => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const target = document.querySelector<HTMLElement>(
    '[role=menuitem][aria-keyshortcuts="F"]'
  )!;
  await act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "f",
        bubbles: true,
        cancelable: true,
      })
    );
  });
  expect(onAction).toHaveBeenCalledWith("unfavorite");
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
test("empty folder selection keeps Cancel available and prevents submitting", async () => {
  const { onAction, onCancel } = await show({
    count: 0,
    addToFolder: { id: "folder", name: "Reading" },
  });
  const [submit, cancel] = document.querySelectorAll("button");
  expect(submit.textContent).toContain("Reading");
  expect(submit.disabled).toBe(true);
  await act(() => {
    submit.click();
    cancel.click();
  });
  expect(onAction).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);
});
test("Trash shows restore and permanent deletion instead of the regular menu", async () => {
  const { onAction } = await show({ view: "trash" });
  const [restore, remove] = document.querySelectorAll("button");
  expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull();
  await act(() => restore.click());
  expect(onAction).toHaveBeenLastCalledWith("restore");
  await act(() => remove.click());
  expect(onAction).toHaveBeenLastCalledWith("deleteForever");
});
test("Escape returns focus to More without cancelling selection", async () => {
  const { onAction, onCancel } = await show();
  const trigger = document.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"]'
  )!;
  await act(() => trigger.click());
  const first = document.querySelector<HTMLElement>("[role=menuitem]")!;
  await act(() => {
    first.focus();
    first.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
  });
  for (let turn = 0; turn < 100 && document.activeElement !== trigger; turn++) {
    await act(async () => {
      await Bun.sleep(5);
    });
  }
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement === trigger).toBe(true);
  expect(onAction).not.toHaveBeenCalled();
  expect(onCancel).not.toHaveBeenCalled();
});

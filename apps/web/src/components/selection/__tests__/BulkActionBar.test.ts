import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { BulkActionBar } = await import("../BulkActionBar");
let root: Page;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.innerHTML = "";
    })
  )
);
const plain = {
  addToFolder: null as { id: string; name: string } | null,
  allFavorited: false,
  busy: false,
  count: 2,
  folder: null,
  view: "library" as "archive" | "library" | "trash",
};
const show = Effect.fnUntraced(function* (props: Partial<typeof plain> = {}) {
  root = openPage(document.body.appendChild(document.createElement("div")));
  const onAction = mock((_action: string) => undefined);
  const onCancel = mock(() => undefined);
  yield* act(() =>
    root.show(
      draw(BulkActionBar, { ...plain, ...props }, (event) =>
        event._tag === "Acted" ? onAction(event.action) : onCancel()
      )
    )
  );
  return { onAction, onCancel };
});
it.live(
  "F in an all-favorite selection runs Unfavorite once and closes the menu",
  () =>
    Effect.gen(function* () {
      const { onAction } = yield* show({ allFavorited: true });
      const trigger = document.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]'
      )!;
      yield* act(() => trigger.click());
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const target = document.querySelector<HTMLElement>(
        '[role=menuitem][aria-keyshortcuts="F"]'
      )!;
      yield* act(() => {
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
    })
);
it.live(
  "empty folder selection keeps Cancel available and prevents submitting",
  () =>
    Effect.gen(function* () {
      const { onAction, onCancel } = yield* show({
        count: 0,
        addToFolder: { id: "folder", name: "Reading" },
      });
      const [submit, cancel] = document.querySelectorAll("button");
      expect(submit.textContent).toContain("Reading");
      expect(submit.disabled).toBe(true);
      yield* act(() => {
        submit.click();
        cancel.click();
      });
      expect(onAction).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledTimes(1);
    })
);
it.live(
  "Trash shows restore and permanent deletion instead of the regular menu",
  () =>
    Effect.gen(function* () {
      const { onAction } = yield* show({ view: "trash" });
      const [restore, remove] = document.querySelectorAll("button");
      expect(document.querySelector('[aria-haspopup="menu"]')).toBeNull();
      yield* act(() => restore.click());
      expect(onAction).toHaveBeenLastCalledWith("restore");
      yield* act(() => remove.click());
      expect(onAction).toHaveBeenLastCalledWith("deleteForever");
    })
);
it.live("Escape returns focus to More without cancelling selection", () =>
  Effect.gen(function* () {
    const { onAction, onCancel } = yield* show();
    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]'
    )!;
    yield* act(() => trigger.click());
    const first = document.querySelector<HTMLElement>("[role=menuitem]")!;
    yield* act(() => {
      first.focus();
      first.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    for (
      let turn = 0;
      turn < 100 && document.activeElement !== trigger;
      turn++
    ) {
      yield* act(() =>
        Effect.gen(function* () {
          yield* Effect.sleep(5);
        })
      );
    }
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement === trigger).toBe(true);
    expect(onAction).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
  })
);

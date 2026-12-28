import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { RichEditor, RichEditorOptions } from "../richEditor";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { englishTranslator } = await import("@/lib/englishTranslators");
const { runInScope } = await import("@/lib/scoped");
const { attachRichEditor } = await import("../richEditor");
afterAll(() => GlobalRegistrator.unregister());

const t = englishTranslator("textEditor");
let close: (() => void) | undefined;
afterEach(() => {
  close?.();
  document.body.innerHTML = "";
});

const attach = (options: Partial<RichEditorOptions> = {}) => {
  const element = document.body.appendChild(document.createElement("div"));
  const reports = {
    changed: mock((_markdown: string) => undefined),
    fullScreen: mock(() => false),
    limitExceeded: mock(() => undefined),
    openCard: mock((_id: string) => undefined),
    pasteFiles: mock((_files: File[]) => false),
    save: mock(() => true),
  };
  const all = { t, value: "", ...options };
  let attached: RichEditor | undefined;
  close = runInScope(
    attachRichEditor(element, all, reports).pipe(
      Effect.tap((made) =>
        Effect.sync(() => {
          attached = made;
        })
      )
    )
  );
  if (!attached) {
    throw new Error("The editor didn't attach at once");
  }
  return { ...attached, element, options: all, reports };
};

const settle = () => window.happyDOM.waitUntilComplete();
const options = () => [...document.querySelectorAll('[role="option"]')];
const names = () => options().map((option) => option.textContent);
const chosen = () =>
  options().find((option) => option.getAttribute("aria-selected") === "true")
    ?.textContent;
const press = (dom: HTMLElement, key: string, more: KeyboardEventInit = {}) =>
  dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...more,
    })
  );

it.live(
  "typing / filters the formatting commands, and Enter runs the highlighted one",
  () =>
    Effect.gen(function* () {
      const { editor, reports } = attach();
      const { dom } = editor.view;
      editor.commands.insertContent("/heading");
      yield* Effect.promise(() => settle());
      expect(names()).toEqual(["Heading 1", "Heading 2", "Heading 3"]);
      const list = document.querySelector('[role="listbox"]');
      expect(list?.getAttribute("aria-label")).toBe("Formatting commands");
      expect(dom.getAttribute("aria-controls")).toBe(list?.id ?? "");

      press(dom, "ArrowDown");
      yield* Effect.promise(() => settle());
      expect(chosen()).toBe("Heading 2");
      expect(dom.getAttribute("aria-activedescendant")).toBe(
        options()[1]?.id ?? ""
      );

      press(dom, "Enter");
      editor.commands.insertContent("Plans");
      yield* Effect.promise(() => settle());
      expect(options()).toHaveLength(0);
      expect(dom.hasAttribute("aria-controls")).toBe(false);
      expect(reports.changed).toHaveBeenLastCalledWith("## Plans");
    })
);

it.live(
  "a query no command matches leaves no list, and Escape closes one that opened",
  () =>
    Effect.gen(function* () {
      const { editor } = attach({ blurOnEscape: true });
      editor.commands.insertContent("/zzz");
      yield* Effect.promise(() => settle());
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      editor.commands.setContent("");
      editor.commands.insertContent("/quote");
      yield* Effect.promise(() => settle());
      expect(names()).toEqual(["Quote"]);
      press(editor.view.dom, "Escape");
      yield* Effect.promise(() => settle());
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(editor.getText()).toBe("/quote");
    })
);

it.live(
  "[[ searches cards, says so when none match, and links the one picked",
  () =>
    Effect.gen(function* () {
      const search = mock((query: string) =>
        Effect.succeed(
          query === "nothing"
            ? []
            : [{ id: "card_1", title: "Trip ideas", type: "link" as const }]
        )
      );
      const { editor, reports } = attach({ cardLinks: { search } });
      editor.commands.insertContent("[[nothing");
      expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
      // Enter waits for the answer instead of breaking the line.
      press(editor.view.dom, "Enter");
      expect(editor.getText()).toBe("[[nothing");
      yield* Effect.promise(() => settle());
      expect(document.querySelector('[role="status"]')?.textContent).toBe(
        t("cardLinkMenu.noMatches")
      );

      editor.commands.setContent("");
      editor.commands.insertContent("[[trip");
      yield* Effect.promise(() => settle());
      expect(search).toHaveBeenLastCalledWith("trip");
      expect(names()).toEqual(["Trip ideas"]);
      (options()[0] as HTMLElement).click();
      yield* Effect.promise(() => settle());
      expect(options()).toHaveLength(0);
      expect(reports.changed.mock.lastCall?.[0]).toContain("Trip ideas");
      expect(reports.changed.mock.lastCall?.[0]).toContain("card_1");
    })
);

test("an edit reaches the owner before the save key that follows it", () => {
  const { editor, reports } = attach();
  editor.commands.insertContent("Milk");
  expect(reports.changed).toHaveBeenLastCalledWith("Milk");
  press(editor.view.dom, "Enter", { ctrlKey: true });
  expect(reports.save).toHaveBeenCalledTimes(1);
  expect(reports.changed).toHaveBeenCalledTimes(1);
});

it.live(
  "a table shows its options while the caret is in it, and not once read-only",
  () =>
    Effect.gen(function* () {
      const {
        editor,
        element,
        options: given,
        show,
      } = attach({
        value: "| A | B |\n| --- | --- |\n| 1 | 2 |",
      });
      const button = () =>
        element.querySelector(`button[aria-label="${t("table.options")}"]`);
      expect(button()).toBeNull();
      editor.commands.focus(3);
      yield* Effect.promise(() => settle());
      expect(button()).not.toBeNull();
      (button() as HTMLElement).click();
      yield* Effect.promise(() => settle());
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(
        (row) => row.textContent === t("table.addRowBelow")
      );
      (item as HTMLElement | undefined)?.click();
      yield* Effect.promise(() => settle());
      expect(element.querySelectorAll("tr")).toHaveLength(3);

      show({ ...given, disabled: true });
      yield* Effect.promise(() => settle());
      expect(editor.isEditable).toBe(false);
      expect(button()).toBeNull();
    })
);

test("an owner handing back an earlier edit doesn't undo a newer one", () => {
  const { editor, options: given, show } = attach();
  editor.commands.insertContent("Mil");
  editor.commands.insertContent("k");
  show({ ...given, value: "Mil" });
  expect(editor.getText()).toBe("Milk");
  show({ ...given, value: "Milk" });
  show({ ...given, value: "Mil" });
  expect(editor.getText()).toBe("Mil");
});

it.live(
  "Escape closes an open list first, then is left for the dialog around the editor",
  () =>
    Effect.gen(function* () {
      const { editor } = attach();
      const { dom } = editor.view;
      editor.commands.insertContent("/heading");
      yield* Effect.promise(() => settle());
      expect(options()).toHaveLength(3);
      expect(press(dom, "Escape")).toBe(false);
      yield* Effect.promise(() => settle());
      expect(options()).toHaveLength(0);
      expect(press(dom, "Escape")).toBe(true);
    })
);

test("takes the caret over from Markdown, wherever it was", () => {
  const value = "# Title\n\nSome **bold** words\n\n- one\n- two";
  const { editor, focusAt } = attach({ value });
  const before = (caret: number) => {
    focusAt(value, caret);
    const { $from } = editor.state.selection;
    return $from.parent.textContent.slice(0, $from.parentOffset);
  };
  expect(before(value.indexOf("ds\n"))).toBe("Some bold wor");
  expect(before(value.indexOf("ld**"))).toBe("Some bo");
  expect(before(value.indexOf("Some"))).toBe("");
  expect(before(value.indexOf("ne\n"))).toBe("o");
  expect(before(value.length)).toBe("two");
});

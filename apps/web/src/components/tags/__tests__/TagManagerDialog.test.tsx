import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TagManagerDialog } = await import("../TagManagerDialog");
afterAll(() => GlobalRegistrator.unregister());

async function mount(operation: "merge" | "rename") {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const tags = ["old", "alpha", "beta"].map((name) => ({ name, count: 1 }));
  const start = mock(() => Effect.void);
  const mode = mock(() => undefined);
  await act(() =>
    root.render(
      <TagManagerDialog
        mode={operation}
        onModeChange={mode}
        onOpenChange={() => undefined}
        onStart={start}
        open
        tag={tags[0]}
        tags={tags}
      />
    )
  );
  await window.happyDOM.waitUntilComplete();
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing tag field");
  }
  const dispose = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return { container, mode, start, input, dispose };
}
test("IME leaves merge navigation alone and Enter selects before it submits", async () => {
  const { input, start, container, dispose } = await mount("merge");
  const active = () =>
    document.getElementById(input.getAttribute("aria-activedescendant") ?? "")
      ?.textContent;
  const press = async (key: string, isComposing = false) => {
    const keydown = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      isComposing,
    });
    await act(() => {
      input.dispatchEvent(keydown);
    });
    await window.happyDOM.waitUntilComplete();
    return keydown.defaultPrevented;
  };
  expect(active()).toContain("alpha");
  expect(await press("ArrowDown", true)).toBe(false);
  expect(active()).toContain("alpha");
  expect(await press("ArrowUp")).toBe(true);
  expect(active()).toContain("beta");
  expect(await press("Enter")).toBe(true);
  expect(
    container.querySelector("[aria-selected=true]")?.textContent
  ).toContain("beta");
  expect(start).not.toHaveBeenCalled();
  expect(await press("Enter")).toBe(false);
  await dispose();
});
test("renaming to an existing tag offers a merge and keeps submit disabled", async () => {
  const { input, start, container, mode, dispose } = await mount("rename");
  const submit = container.querySelector<HTMLButtonElement>(
    'button[type="submit"]'
  );
  if (!submit) {
    throw new Error("Missing submit button");
  }
  expect(submit.disabled).toBe(true);
  await act(() => {
    input.focus();
  });
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(3);
  await act(() => {
    input.value = "#ALPHA";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  await window.happyDOM.waitUntilComplete();
  expect(submit.disabled).toBe(true);
  await act(() =>
    container.querySelector<HTMLButtonElement>("[role=alert] button")?.click()
  );
  expect(mode).toHaveBeenCalledWith("merge", "alpha");
  expect(start).not.toHaveBeenCalled();
  await dispose();
});

test("an IME commit does not add a tag and removal keeps user and Teak tags separate", async () => {
  const { TagManagementModal } = await import("../TagManagementModal");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const editor = {
    error: null,
    input: "draft",
    addTag: mock(() => undefined),
    setInput: mock(() => undefined),
    removeTag: mock(() => undefined),
    removeAiTag: mock(() => undefined),
  };
  await act(() =>
    root.render(
      <TagManagementModal
        aiTags={["ai"]}
        editor={editor}
        onOpenChange={() => undefined}
        open
        userTags={["manual"]}
      />
    )
  );
  await window.happyDOM.waitUntilComplete();
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing tag field");
  }
  const enter = (isComposing: boolean) =>
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          isComposing,
        })
      );
    });
  await enter(true);
  expect(editor.addTag).not.toHaveBeenCalled();
  await enter(false);
  expect(editor.addTag).toHaveBeenCalledTimes(1);
  const remove = async (tag: string) => {
    const chip = Array.from(container.querySelectorAll("span")).find(
      (s) => s.textContent === tag
    );
    await act(() => chip?.parentElement?.querySelector("button")?.click());
  };
  await remove("ai");
  expect(editor.removeAiTag).toHaveBeenCalledWith("ai");
  expect(editor.removeTag).not.toHaveBeenCalled();
  await remove("manual");
  expect(editor.removeTag).toHaveBeenCalledWith("manual");
  await act(() => root.unmount());
  container.remove();
});

test("removing picked and typed tags preserves existing leading hashes, deduplicates, and clears picks on reopen", async () => {
  const { BulkTagsDialog } = await import("../../selection/BulkTagsDialog");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const submit = mock(() => undefined);
  const open = async (visible: boolean) => {
    await act(() =>
      root.render(
        <BulkTagsDialog
          mode="remove"
          onOpenChange={() => undefined}
          onSubmit={submit}
          open={visible}
          selectedCount={2}
          suggestions={["#old", "manual"]}
        />
      )
    );
    await window.happyDOM.waitUntilComplete();
  };
  await open(true);
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing bulk tags field");
  }
  await act(() =>
    container.querySelector<HTMLButtonElement>("[aria-pressed]")?.click()
  );
  await act(() => {
    input.value = "#old, #typed";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
  });
  await act(() =>
    container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
  );
  expect(submit).toHaveBeenCalledWith(["#old", "#typed"]);
  await open(false);
  await open(true);
  expect(container.querySelector("input")?.value).toBe("");
  expect(container.querySelector('[aria-pressed="true"]')).toBeNull();
  expect(
    container.querySelector<HTMLButtonElement>('button[type="submit"]')
      ?.disabled
  ).toBe(true);
  await act(() => root.unmount());
  container.remove();
});

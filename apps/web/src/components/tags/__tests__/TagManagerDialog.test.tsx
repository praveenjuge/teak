import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/components/ui/EffectView");
const { TagManager } = await import("../TagManager");
afterAll(() => GlobalRegistrator.unregister());

async function mount(operation: "merge" | "rename") {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const items = ["old", "alpha", "beta"].map((name) => ({ name, count: 1 }));
  transport.reset();
  transport.seed("getTagSummary", { summary: { isComplete: true, items } });
  transport.seed("getLatestTagOperation", { operation: null });
  const emitted = mock();
  await act(async () => {
    root.render(
      <transport.Provider>
        <EffectView
          component={TagManager}
          onEmit={emitted}
          props={{ mode: operation, open: true, tag: items[0], target: null }}
        />
      </transport.Provider>
    );
    await transport.settle();
  });
  await act(transport.settle);
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing tag field");
  }
  const dispose = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return { container, emitted, input, dispose };
}
test("IME leaves merge navigation alone and Enter selects before it submits", async () => {
  const { input, container, dispose } = await mount("merge");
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
    await act(transport.settle);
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
  expect(transport.calls).toHaveLength(0);
  expect(await press("Enter")).toBe(false);
  await dispose();
});
test("renaming to an existing tag offers a merge and keeps submit disabled", async () => {
  const { input, container, emitted, dispose } = await mount("rename");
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
  await act(transport.settle);
  expect(submit.disabled).toBe(true);
  await act(() =>
    container.querySelector<HTMLButtonElement>("[role=alert] button")?.click()
  );
  expect(emitted.mock.calls[0]?.[0]).toMatchObject({
    _tag: "MergeInto",
    target: "alpha",
  });
  expect(transport.calls).toHaveLength(0);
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
  await act(transport.settle);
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
    await act(transport.settle);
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

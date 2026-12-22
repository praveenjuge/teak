import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let undo: (() => void) | undefined;
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(
    (_message: string, options?: { action?: { onClick: () => void } }) => {
      undo = options?.action?.onClick;
    },
    { error: () => undefined, success: () => undefined }
  ),
}));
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

const cardOf = (tags: string[], id = "card_a") => ({
  aiTags: ["ai"],
  id,
  isHidden: false,
  tags,
});
async function mountCardTags() {
  const { TagManagementModal } = await import("../TagManagementModal");
  transport.reset();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const show = async (card: ReturnType<typeof cardOf> | null) => {
    await act(() =>
      root.render(
        <transport.Provider>
          <TagManagementModal card={card} onOpenChange={() => undefined} open />
        </transport.Provider>
      )
    );
    await act(transport.settle);
  };
  const input = () => {
    const field = container.querySelector("input");
    if (!field) {
      throw new Error("Missing tag field");
    }
    return field;
  };
  const type = (value: string) =>
    act(async () => {
      input().value = value;
      input().dispatchEvent(new InputEvent("input", { bubbles: true }));
      await transport.settle();
    });
  const enter = (isComposing = false) =>
    act(async () => {
      input().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          isComposing,
        })
      );
      await transport.settle();
    });
  const remove = (tag: string) =>
    act(async () => {
      [...container.querySelectorAll("span")]
        .find(({ textContent }) => textContent === tag)
        ?.parentElement?.querySelector("button")
        ?.click();
      await transport.settle();
    });
  const dispose = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  return { container, dispose, enter, input, remove, show, type };
}
const sent = () => transport.calls.map(({ args, path }) => [path, args]);
const tagsSent = (tags: string[], cardId = "card_a") => [
  "updateCard",
  { body: { tags }, params: { cardId } },
];

test("an IME commit does not add a tag, and quick edits build on each other", async () => {
  const dialog = await mountCardTags();
  await dialog.show(cardOf(["manual"]));
  await dialog.type("#Draft");
  await dialog.enter(true);
  expect(sent()).toEqual([]);
  await dialog.enter();
  expect(dialog.input().value).toBe("");
  // The card still shows its old tags, and the next edits keep "draft".
  await dialog.type("later");
  await dialog.enter();
  await dialog.remove("manual");
  expect(sent()).toEqual([
    tagsSent(["manual", "draft"]),
    tagsSent(["manual", "draft", "later"]),
    tagsSent(["draft", "later"]),
  ]);
  await dialog.dispose();
});

test("a Teak tag is removed apart from the card's own", async () => {
  const dialog = await mountCardTags();
  await dialog.show(cardOf(["manual"]));
  await dialog.remove("ai");
  expect(JSON.stringify(sent())).toContain('"ai"');
  expect(JSON.stringify(sent())).not.toContain("manual");
  await dialog.dispose();
});

test("a refused edit is dropped from the next one", async () => {
  const dialog = await mountCardTags();
  await dialog.show(cardOf(["manual"]));
  transport.onCall(() => Promise.reject(new Error("refused")));
  await dialog.type("draft");
  await dialog.enter();
  transport.onCall(() => Promise.resolve(null));
  await dialog.type("later");
  await dialog.enter();
  expect(sent().at(-1)).toEqual(tagsSent(["manual", "later"]));
  await dialog.dispose();
});

test("a tag that can't be added says why and stays typed; another card starts over", async () => {
  const dialog = await mountCardTags();
  await dialog.show(cardOf(["manual"]));
  await dialog.type("a".repeat(65));
  await dialog.enter();
  expect(dialog.container.querySelector("[role=alert]")?.textContent).toBe(
    "Each tag must be at most 64 characters"
  );
  expect(dialog.input().value).toBe("a".repeat(65));
  await dialog.show(cardOf(["other"], "card_b"));
  expect(dialog.input().value).toBe("");
  expect(dialog.container.querySelector("[role=alert]")).toBeNull();
  await dialog.show(null);
  await dialog.type("draft");
  await dialog.enter();
  expect(sent()).toEqual([]);
  await dialog.dispose();
});

test("Undo on a tag that hid the card takes only that tag off", async () => {
  const dialog = await mountCardTags();
  await dialog.show(cardOf(["work"]));
  await dialog.type("secret");
  await dialog.enter();
  await dialog.show(null);
  await act(async () => {
    undo?.();
    await transport.settle();
  });
  expect(sent()).toEqual([tagsSent(["work", "secret"]), tagsSent(["work"])]);
  await dialog.dispose();
});

test("removing picked and typed tags preserves existing leading hashes, deduplicates, and clears picks on reopen", async () => {
  const { EffectView } = await import("@/components/ui/EffectView");
  const { BulkTagsDialog } = await import("../../selection/BulkTagsDialog");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const submit = mock((_tags: string[]) => undefined);
  const open = async (visible: boolean) => {
    await act(() =>
      root.render(
        <EffectView
          component={BulkTagsDialog}
          onEmit={(event) =>
            event._tag === "Save" ? submit([...event.tags]) : undefined
          }
          props={{
            count: 2,
            mode: "remove",
            open: visible,
            suggestions: ["#old", "manual"],
          }}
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

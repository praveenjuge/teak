import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const writes: { args: unknown; name: string }[] = [];
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const toasts: string[] = [];
let lastAction: { onClick: (event: Event) => void } | undefined;
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign((message: string) => toasts.push(message), {
    dismiss: () => undefined,
    error: (message: string) => toasts.push(message),
    loading: (message: string) => toasts.push(message),
    success: (message: string, options?: { action?: typeof lastAction }) => {
      toasts.push(message);
      lastAction = options?.action;
    },
  }),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { FolderDialog } = await import("../FolderDialog");

const blank = { focusQuery: false, folder: null, query: null, queryNote: null };

let root: Page | undefined;

beforeEach(() => {
  transport.seed("listFolders", { items: [] });
  transport.seed("getFolderRuleRun", null);
  transport.onCall((call) => {
    writes.push({ name: call.path, args: call.args });
    return Promise.resolve({
      id: "folder_1",
      name: "Fonts",
      ruleRunId: "run_2",
    });
  });
});

afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
  writes.length = 0;
  toasts.length = 0;
  transport.reset();
});

interface Rules {
  autoFile: { enabled: boolean; query: string } | null;
  autoTags: string[];
}

const folder = (rules?: Rules, kind: "manual" | "smart" = "manual") => ({
  id: "folder_1",
  cardCount: kind === "smart" ? null : 2,
  color: null,
  createdAt: 1,
  kind,
  name: "Fonts",
  updatedAt: 1,
  query: kind === "smart" ? "tag:fonts" : null,
  rules: rules ?? null,
  ruleRunId: rules ? "run_1" : null,
});

async function render(target: ReturnType<typeof folder> | null = folder()) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(() =>
    root?.show(draw(FolderDialog, { ...blank, folder: target, open: true }))
  );
  await act(transport.settle);
}

const text = () => document.body.textContent ?? "";
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) =>
      element.textContent === name ||
      element.getAttribute("aria-label") === name
  ) as HTMLButtonElement | undefined;
const labelled = (label: string) => {
  const target = [...document.querySelectorAll("label")].find(
    (element) => element.textContent === label
  );
  return document.getElementById(
    target?.getAttribute("for") ?? ""
  ) as HTMLInputElement;
};

async function typeInto(element: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  await act(() => {
    setValue?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const save = () =>
  act(async () => {
    button("Save")?.click();
    await transport.settle();
  });

describe("FolderDialog rules", () => {
  test("warns about a hidden tag still being typed, since Save adds it", async () => {
    await render();
    await act(() => {
      button("Add a rule")?.click();
    });
    await typeInto(labelled("Add these tags"), "hidden");
    expect(text()).toContain(
      "Cards in this folder will be hidden from your library, because of the tag hidden."
    );
  });

  test("reads a typed #Secret as the tag secret, as the server saves it", async () => {
    await render();
    await act(() => {
      button("Add a rule")?.click();
    });
    await typeInto(labelled("Add these tags"), "#Secret");
    expect(text()).toContain(
      "Cards in this folder will be hidden from your library, because of the tag Secret."
    );
  });

  test("a typed # alone says to name the tag", async () => {
    await render();
    await act(() => {
      button("Add a rule")?.click();
    });
    await typeInto(labelled("Add these tags"), "#");
    expect(text()).toContain("Name the tag");
  });

  test("a saved #secret auto-tag isn't a hidden tag, so it doesn't warn", async () => {
    await render(folder({ autoTags: ["#secret"], autoFile: null }));
    expect(text()).toContain("#secret");
    expect(text()).not.toContain("will be hidden from your library");
  });

  test("renaming alone leaves the rules out of the change", async () => {
    await render(folder({ autoTags: ["type"], autoFile: null }));
    await typeInto(labelled("Name"), "Type");
    await save();
    expect(writes).toEqual([
      {
        name: "updateFolder",
        args: {
          params: { folderId: "folder_1" },
          body: { name: "Type", color: null },
        },
      },
    ]);
  });

  test("shows why a search can't be a rule and won't save it", async () => {
    transport.seed("previewFolderRule", {
      error:
        "Folder rules can't use like: or mood:. Search by words, tags, type or site instead",
    });
    await render(
      folder({ autoTags: [], autoFile: { query: "mood:calm", enabled: true } })
    );
    await typeInto(labelled("Auto-file cards that match"), "mood:calm ");
    expect(text()).toContain("Folder rules can't use like: or mood:");
    expect(button("Save")?.disabled).toBe(true);
  });
});

const enter = (input: HTMLElement, options: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  input.dispatchEvent(event);
  return event.defaultPrevented;
};

test("a tag accepts Enter after IME composition ends without submitting the form", async () => {
  await render();
  await act(() => {
    button("Add a rule")?.click();
  });
  const input = labelled("Add these tags");
  await typeInto(input, "東京");
  await act(() => {
    expect(enter(input, { isComposing: true })).toBe(false);
  });
  expect(input.value).toBe("東京");
  await act(() => {
    expect(enter(input)).toBe(true);
  });
  expect(labelled("Add these tags")).toBe(input);
  expect(input.value).toBe("");
  expect(writes).toHaveLength(0);
});

test("a smart folder search submits on Enter but not while composing or holding Shift", async () => {
  await render(folder(undefined, "smart"));
  const query = document.querySelector("textarea");
  if (!query) {
    throw new Error("Missing search field");
  }
  await act(() => {
    query.value = "tag:東京";
    query.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(() => {
    expect(enter(query, { isComposing: true })).toBe(false);
    expect(enter(query, { shiftKey: true })).toBe(false);
  });
  expect(writes).toHaveLength(0);
  await act(async () => {
    expect(enter(query)).toBe(true);
    await transport.settle();
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    name: "updateFolder",
    args: { body: { query: "tag:東京" } },
  });
});

test("saved rules tell how their run went, also once closed, and undo it", async () => {
  await render(folder({ autoTags: ["type"], autoFile: null }));
  const input = labelled("Add these tags");
  await typeInto(input, "serif");
  transport.seed("getFolderRuleRun", {
    canUndo: true,
    changedCount: 3,
    id: "run_2",
    status: "done",
  });
  await save();
  expect(writes[0]).toMatchObject({
    args: { body: { autoFileQuery: null, autoTags: ["type", "serif"] } },
    name: "updateFolder",
  });
  await act(() => root?.show(draw(FolderDialog, { ...blank, open: false })));
  await act(transport.settle);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toContain("3");
  await act(async () => {
    lastAction?.onClick(new Event("click"));
    await transport.settle();
  });
  expect(writes[1]).toEqual({
    args: { params: { folderId: "folder_1", runId: "run_2" } },
    name: "undoFolderRuleRun",
  });
});

test("a save answered after the dialog reopened for another folder leaves it alone", async () => {
  let answer: (value: unknown) => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      })
  );
  const told: string[] = [];
  const show = (target: ReturnType<typeof folder>, open: boolean) =>
    act(() =>
      root?.show(
        draw(FolderDialog, { ...blank, folder: target, open }, ({ _tag }) =>
          told.push(_tag)
        )
      )
    );
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  const first = folder();
  await show(first, true);
  await typeInto(labelled("Name"), "Type");
  await save();
  await show(first, false);
  await show({ ...first, id: "folder_2", name: "Maps" }, true);
  await act(async () => {
    answer({ id: "folder_1", name: "Type", ruleRunId: null });
    await transport.settle();
  });
  expect(told).toEqual(["Saved"]);
  expect(labelled("Name").value).toBe("Maps");
});

test("a new smart folder suggests a name, and reopening starts over", async () => {
  const saved = mock();
  const dialog = (open: boolean, query: string) =>
    draw(FolderDialog, { ...blank, open, query }, (event) => {
      if (event._tag === "Saved") {
        saved({ id: event.id, name: event.name });
      }
    });
  const container = document.body.appendChild(document.createElement("div"));
  root = openPage(container, transport.client);
  const show = async (open: boolean, query: string) => {
    await act(() => root?.show(dialog(open, query)));
    await act(transport.settle);
  };
  await show(true, "tag:fonts");
  expect(labelled("Name").value).toBe("Fonts");
  await typeInto(labelled("Name"), "Type");
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    await transport.settle();
  });
  expect(writes).toEqual([
    {
      args: { body: { kind: "smart", name: "Type", query: "tag:fonts" } },
      name: "createFolder",
    },
  ]);
  expect(saved).toHaveBeenCalledWith({ id: "folder_1", name: "Fonts" });
  await show(false, "tag:fonts");
  await show(true, "tag:maps");
  expect(labelled("Name").value).toBe("Maps");
});

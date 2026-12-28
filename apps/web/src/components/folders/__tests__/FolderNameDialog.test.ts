import { afterEach, beforeEach, describe, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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
    return Effect.succeed({
      id: "folder_1",
      name: "Fonts",
      ruleRunId: "run_2",
    });
  });
});

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      writes.length = 0;
      toasts.length = 0;
      transport.reset();
    })
  )
);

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

const render = Effect.fnUntraced(function* (
  target: ReturnType<typeof folder> | null = folder()
) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() =>
    root?.show(draw(FolderDialog, { ...blank, folder: target, open: true }))
  );
  yield* act(transport.settle);
});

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

const typeInto = Effect.fnUntraced(function* (
  element: HTMLInputElement,
  value: string
) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  yield* act(() => {
    setValue?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

const save = () =>
  act(() =>
    Effect.gen(function* () {
      button("Save")?.click();
      yield* transport.settle();
    })
  );

describe("FolderDialog rules", () => {
  it.live(
    "warns about a hidden tag still being typed, since Save adds it",
    () =>
      Effect.gen(function* () {
        yield* render();
        yield* act(() => {
          button("Add a rule")?.click();
        });
        yield* typeInto(labelled("Add these tags"), "hidden");
        expect(text()).toContain(
          "Cards in this folder will be hidden from your library, because of the tag hidden."
        );
      })
  );

  it.live(
    "reads a typed #Secret as the tag secret, as the server saves it",
    () =>
      Effect.gen(function* () {
        yield* render();
        yield* act(() => {
          button("Add a rule")?.click();
        });
        yield* typeInto(labelled("Add these tags"), "#Secret");
        expect(text()).toContain(
          "Cards in this folder will be hidden from your library, because of the tag Secret."
        );
      })
  );

  it.live("a typed # alone says to name the tag", () =>
    Effect.gen(function* () {
      yield* render();
      yield* act(() => {
        button("Add a rule")?.click();
      });
      yield* typeInto(labelled("Add these tags"), "#");
      expect(text()).toContain("Name the tag");
    })
  );

  it.live(
    "a saved #secret auto-tag isn't a hidden tag, so it doesn't warn",
    () =>
      Effect.gen(function* () {
        yield* render(folder({ autoTags: ["#secret"], autoFile: null }));
        expect(text()).toContain("#secret");
        expect(text()).not.toContain("will be hidden from your library");
      })
  );

  it.live("renaming alone leaves the rules out of the change", () =>
    Effect.gen(function* () {
      yield* render(folder({ autoTags: ["type"], autoFile: null }));
      yield* typeInto(labelled("Name"), "Type");
      yield* save();
      expect(writes).toEqual([
        {
          name: "updateFolder",
          args: {
            params: { folderId: "folder_1" },
            body: { name: "Type", color: null },
          },
        },
      ]);
    })
  );

  it.live("shows why a search can't be a rule and won't save it", () =>
    Effect.gen(function* () {
      transport.seed("previewFolderRule", {
        error:
          "Folder rules can't use like: or mood:. Search by words, tags, type or site instead",
      });
      yield* render(
        folder({
          autoTags: [],
          autoFile: { query: "mood:calm", enabled: true },
        })
      );
      yield* typeInto(labelled("Auto-file cards that match"), "mood:calm ");
      expect(text()).toContain("Folder rules can't use like: or mood:");
      expect(button("Save")?.disabled).toBe(true);
    })
  );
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

it.live(
  "a tag accepts Enter after IME composition ends without submitting the form",
  () =>
    Effect.gen(function* () {
      yield* render();
      yield* act(() => {
        button("Add a rule")?.click();
      });
      const input = labelled("Add these tags");
      yield* typeInto(input, "東京");
      yield* act(() => {
        expect(enter(input, { isComposing: true })).toBe(false);
      });
      expect(input.value).toBe("東京");
      yield* act(() => {
        expect(enter(input)).toBe(true);
      });
      expect(labelled("Add these tags")).toBe(input);
      expect(input.value).toBe("");
      expect(writes).toHaveLength(0);
    })
);

it.live(
  "a smart folder search submits on Enter but not while composing or holding Shift",
  () =>
    Effect.gen(function* () {
      yield* render(folder(undefined, "smart"));
      const query = document.querySelector("textarea");
      if (!query) {
        throw new Error("Missing search field");
      }
      yield* act(() => {
        query.value = "tag:東京";
        query.dispatchEvent(new Event("input", { bubbles: true }));
      });
      yield* act(() => {
        expect(enter(query, { isComposing: true })).toBe(false);
        expect(enter(query, { shiftKey: true })).toBe(false);
      });
      expect(writes).toHaveLength(0);
      yield* act(() =>
        Effect.gen(function* () {
          expect(enter(query)).toBe(true);
          yield* transport.settle();
        })
      );
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({
        name: "updateFolder",
        args: { body: { query: "tag:東京" } },
      });
    })
);

it.live(
  "saved rules tell how their run went, also once closed, and undo it",
  () =>
    Effect.gen(function* () {
      yield* render(folder({ autoTags: ["type"], autoFile: null }));
      const input = labelled("Add these tags");
      yield* typeInto(input, "serif");
      transport.seed("getFolderRuleRun", {
        canUndo: true,
        changedCount: 3,
        id: "run_2",
        status: "done",
      });
      yield* save();
      expect(writes[0]).toMatchObject({
        args: { body: { autoFileQuery: null, autoTags: ["type", "serif"] } },
        name: "updateFolder",
      });
      yield* act(() =>
        root?.show(draw(FolderDialog, { ...blank, open: false }))
      );
      yield* act(transport.settle);
      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toContain("3");
      yield* act(() =>
        Effect.gen(function* () {
          lastAction?.onClick(new Event("click"));
          yield* transport.settle();
        })
      );
      expect(writes[1]).toEqual({
        args: { params: { folderId: "folder_1", runId: "run_2" } },
        name: "undoFolderRuleRun",
      });
    })
);

it.live(
  "a save answered after the dialog reopened for another folder leaves it alone",
  () =>
    Effect.gen(function* () {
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
      yield* show(first, true);
      yield* typeInto(labelled("Name"), "Type");
      yield* save();
      yield* show(first, false);
      yield* show({ ...first, id: "folder_2", name: "Maps" }, true);
      yield* act(() =>
        Effect.gen(function* () {
          answer({ id: "folder_1", name: "Type", ruleRunId: null });
          yield* transport.settle();
        })
      );
      expect(told).toEqual(["Saved"]);
      expect(labelled("Name").value).toBe("Maps");
    })
);

it.live("a new smart folder suggests a name, and reopening starts over", () =>
  Effect.gen(function* () {
    const saved = mock();
    const dialog = (open: boolean, query: string) =>
      draw(FolderDialog, { ...blank, open, query }, (event) => {
        if (event._tag === "Saved") {
          saved({ id: event.id, name: event.name });
        }
      });
    const container = document.body.appendChild(document.createElement("div"));
    root = openPage(container, transport.client);
    const show = Effect.fnUntraced(function* (open: boolean, query: string) {
      yield* act(() => root?.show(dialog(open, query)));
      yield* act(transport.settle);
    });
    yield* show(true, "tag:fonts");
    expect(labelled("Name").value).toBe("Fonts");
    yield* typeInto(labelled("Name"), "Type");
    yield* act(() =>
      Effect.gen(function* () {
        document
          .querySelector<HTMLButtonElement>('button[type="submit"]')
          ?.click();
        yield* transport.settle();
      })
    );
    expect(writes).toEqual([
      {
        args: { body: { kind: "smart", name: "Type", query: "tag:fonts" } },
        name: "createFolder",
      },
    ]);
    expect(saved).toHaveBeenCalledWith({ id: "folder_1", name: "Fonts" });
    yield* show(false, "tag:fonts");
    yield* show(true, "tag:maps");
    expect(labelled("Name").value).toBe("Maps");
  })
);

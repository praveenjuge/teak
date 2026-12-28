import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
let undo: (() => void) | undefined;
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(
    (_message: string, options?: { action?: { onClick: () => void } }) => {
      undo = options?.action?.onClick;
    },
    { error: () => undefined, success: () => undefined }
  ),
}));
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { TagManager } = await import("../TagManager");
afterAll(() => GlobalRegistrator.unregister());

const mount = Effect.fnUntraced(function* (operation: "merge" | "rename") {
  const container = document.body.appendChild(document.createElement("div"));
  const root = openPage(container, transport.client);
  const items = ["old", "alpha", "beta"].map((name) => ({ name, count: 1 }));
  transport.reset();
  transport.seed("getTagSummary", { summary: { isComplete: true, items } });
  transport.seed("getLatestTagOperation", { operation: null });
  const emitted = mock();
  yield* act(() =>
    Effect.gen(function* () {
      root.show(
        draw(
          TagManager,
          { mode: operation, open: true, tag: items[0], target: null },
          emitted
        )
      );
      yield* transport.settle();
    })
  );
  yield* act(transport.settle);
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing tag field");
  }
  const dispose = Effect.fnUntraced(function* () {
    yield* act(() => root.close());
    container.remove();
  });
  return { container, emitted, input, dispose };
});
it.live(
  "IME leaves merge navigation alone and Enter selects before it submits",
  () =>
    Effect.gen(function* () {
      const { input, container, dispose } = yield* mount("merge");
      const active = () =>
        document.getElementById(
          input.getAttribute("aria-activedescendant") ?? ""
        )?.textContent;
      const press = Effect.fnUntraced(function* (
        key: string,
        isComposing = false
      ) {
        const keydown = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          isComposing,
        });
        yield* act(() => {
          input.dispatchEvent(keydown);
        });
        yield* act(transport.settle);
        return keydown.defaultPrevented;
      });
      expect(active()).toContain("alpha");
      expect(yield* press("ArrowDown", true)).toBe(false);
      expect(active()).toContain("alpha");
      expect(yield* press("ArrowUp")).toBe(true);
      expect(active()).toContain("beta");
      expect(yield* press("Enter")).toBe(true);
      expect(
        container.querySelector("[aria-selected=true]")?.textContent
      ).toContain("beta");
      expect(transport.calls).toHaveLength(0);
      expect(yield* press("Enter")).toBe(false);
      yield* dispose();
    })
);
it.live(
  "renaming to an existing tag offers a merge and keeps submit disabled",
  () =>
    Effect.gen(function* () {
      const { input, container, emitted, dispose } = yield* mount("rename");
      const submit = container.querySelector<HTMLButtonElement>(
        'button[type="submit"]'
      );
      if (!submit) {
        throw new Error("Missing submit button");
      }
      expect(submit.disabled).toBe(true);
      yield* act(() => {
        input.focus();
      });
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(3);
      yield* act(() => {
        input.value = "#ALPHA";
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
      yield* act(transport.settle);
      expect(submit.disabled).toBe(true);
      yield* act(() =>
        container
          .querySelector<HTMLButtonElement>("[role=alert] button")
          ?.click()
      );
      expect(emitted.mock.calls[0]?.[0]).toMatchObject({
        _tag: "MergeInto",
        target: "alpha",
      });
      expect(transport.calls).toHaveLength(0);
      yield* dispose();
    })
);

const cardOf = (tags: string[], id = "card_a") => ({
  aiTags: ["ai"],
  id,
  isHidden: false,
  tags,
});
const mountCardTags = Effect.fnUntraced(function* () {
  const { CardTags } = yield* Effect.promise(() => import("../CardTags"));
  transport.reset();
  const container = document.body.appendChild(document.createElement("div"));
  const root = openPage(container, transport.client);
  const show = Effect.fnUntraced(function* (
    card: ReturnType<typeof cardOf> | null
  ) {
    yield* act(() => root.show(draw(CardTags, { card, open: true })));
    yield* act(transport.settle);
  });
  const input = () => {
    const field = container.querySelector("input");
    if (!field) {
      throw new Error("Missing tag field");
    }
    return field;
  };
  const type = (value: string) =>
    act(() =>
      Effect.gen(function* () {
        input().value = value;
        input().dispatchEvent(new InputEvent("input", { bubbles: true }));
        yield* transport.settle();
      })
    );
  const enter = (isComposing = false) =>
    act(() =>
      Effect.gen(function* () {
        input().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            isComposing,
          })
        );
        yield* transport.settle();
      })
    );
  const remove = (tag: string) =>
    act(() =>
      Effect.gen(function* () {
        [...container.querySelectorAll("span")]
          .find(({ textContent }) => textContent === tag)
          ?.parentElement?.querySelector("button")
          ?.click();
        yield* transport.settle();
      })
    );
  const dispose = Effect.fnUntraced(function* () {
    yield* act(() => root.close());
    container.remove();
  });
  return { container, dispose, enter, input, remove, show, type };
});
const sent = () => transport.calls.map(({ args, path }) => [path, args]);
const tagsSent = (tags: string[], cardId = "card_a") => [
  "updateCard",
  { body: { tags }, params: { cardId } },
];

it.live(
  "an IME commit does not add a tag, and quick edits build on each other",
  () =>
    Effect.gen(function* () {
      const dialog = yield* mountCardTags();
      yield* dialog.show(cardOf(["manual"]));
      yield* dialog.type("#Draft");
      yield* dialog.enter(true);
      expect(sent()).toEqual([]);
      yield* dialog.enter();
      expect(dialog.input().value).toBe("");
      // The card still shows its old tags, and the next edits keep "draft".
      yield* dialog.type("later");
      yield* dialog.enter();
      yield* dialog.remove("manual");
      expect(sent()).toEqual([
        tagsSent(["manual", "draft"]),
        tagsSent(["manual", "draft", "later"]),
        tagsSent(["draft", "later"]),
      ]);
      yield* dialog.dispose();
    })
);

it.live("a Teak tag is removed apart from the card's own", () =>
  Effect.gen(function* () {
    const dialog = yield* mountCardTags();
    yield* dialog.show(cardOf(["manual"]));
    yield* dialog.remove("ai");
    expect(JSON.stringify(sent())).toContain('"ai"');
    expect(JSON.stringify(sent())).not.toContain("manual");
    yield* dialog.dispose();
  })
);

it.live("a refused edit is dropped from the next one", () =>
  Effect.gen(function* () {
    const dialog = yield* mountCardTags();
    yield* dialog.show(cardOf(["manual"]));
    transport.onCall(() => Effect.fail(new Error("refused")));
    yield* dialog.type("draft");
    yield* dialog.enter();
    transport.onCall(() => Effect.succeed(null));
    yield* dialog.type("later");
    yield* dialog.enter();
    expect(sent().at(-1)).toEqual(tagsSent(["manual", "later"]));
    yield* dialog.dispose();
  })
);

it.live(
  "a tag that can't be added says why and stays typed; another card starts over",
  () =>
    Effect.gen(function* () {
      const dialog = yield* mountCardTags();
      yield* dialog.show(cardOf(["manual"]));
      yield* dialog.type("a".repeat(65));
      yield* dialog.enter();
      expect(dialog.container.querySelector("[role=alert]")?.textContent).toBe(
        "Each tag must be at most 64 characters"
      );
      expect(dialog.input().value).toBe("a".repeat(65));
      yield* dialog.show(cardOf(["other"], "card_b"));
      expect(dialog.input().value).toBe("");
      expect(dialog.container.querySelector("[role=alert]")).toBeNull();
      yield* dialog.show(null);
      yield* dialog.type("draft");
      yield* dialog.enter();
      expect(sent()).toEqual([]);
      yield* dialog.dispose();
    })
);

it.live("Undo on a tag that hid the card takes only that tag off", () =>
  Effect.gen(function* () {
    const dialog = yield* mountCardTags();
    yield* dialog.show(cardOf(["work"]));
    yield* dialog.type("secret");
    yield* dialog.enter();
    yield* dialog.show(null);
    yield* act(() =>
      Effect.gen(function* () {
        undo?.();
        yield* transport.settle();
      })
    );
    expect(sent()).toEqual([tagsSent(["work", "secret"]), tagsSent(["work"])]);
    yield* dialog.dispose();
  })
);

it.live(
  "removing picked and typed tags preserves existing leading hashes, deduplicates, and clears picks on reopen",
  () =>
    Effect.gen(function* () {
      const { BulkTagsDialog } = yield* Effect.promise(
        () => import("../../selection/BulkTagsDialog")
      );
      const container = document.body.appendChild(
        document.createElement("div")
      );
      const root = openPage(container, transport.client);
      const submit = mock((_tags: string[]) => undefined);
      const open = Effect.fnUntraced(function* (visible: boolean) {
        yield* act(() =>
          root.show(
            draw(
              BulkTagsDialog,
              {
                count: 2,
                mode: "remove",
                open: visible,
                suggestions: ["#old", "manual"],
              },
              (event) =>
                event._tag === "Save" ? submit([...event.tags]) : undefined
            )
          )
        );
        yield* act(transport.settle);
      });
      yield* open(true);
      const input = container.querySelector("input");
      if (!input) {
        throw new Error("Missing bulk tags field");
      }
      yield* act(() =>
        container.querySelector<HTMLButtonElement>("[aria-pressed]")?.click()
      );
      yield* act(() => {
        input.value = "#old, #typed";
        input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
      yield* act(() =>
        container
          .querySelector<HTMLButtonElement>('button[type="submit"]')
          ?.click()
      );
      expect(submit).toHaveBeenCalledWith(["#old", "#typed"]);
      yield* open(false);
      yield* open(true);
      expect(container.querySelector("input")?.value).toBe("");
      expect(container.querySelector('[aria-pressed="true"]')).toBeNull();
      expect(
        container.querySelector<HTMLButtonElement>('button[type="submit"]')
          ?.disabled
      ).toBe(true);
      yield* act(() => root.close());
      container.remove();
    })
);

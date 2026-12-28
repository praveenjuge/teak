import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const notices: string[] = [];
let undo: (() => void) | undefined;
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(
    (message: string, options?: { action?: { onClick: () => void } }) => {
      notices.push(message);
      undo = options?.action?.onClick;
    },
    {
      error: (message: string) => notices.push(message),
      success: () => undefined,
    }
  ),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { cardQueries } = await import("@/lib/queries/cards");
const { CardTagField } = await import("../CardTagField");

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      undo = undefined;
      notices.length = 0;
      transport.reset();
      document.body.replaceChildren();
    })
  )
);

const step = (action: () => void) =>
  act(() =>
    Effect.gen(function* () {
      action();
      yield* transport.settle();
    })
  );

const show = Effect.fnUntraced(function* (
  tags: string[],
  { aiTags = [], id = "card_a", readOnly = false } = {} as {
    aiTags?: string[];
    id?: string;
    readOnly?: boolean;
  }
) {
  if (!root) {
    root = openPage(
      document.body.appendChild(document.createElement("div")),
      transport.client
    );
  }
  yield* step(() =>
    root?.show(
      draw(CardTagField, {
        card: { aiTags, id, isHidden: false, tags },
        readOnly,
      })
    )
  );
});
const field = () => {
  const input = document.querySelector("input");
  if (!input) {
    throw new Error("No tag field");
  }
  return input;
};
const press = Effect.fnUntraced(function* (key: string, isComposing = false) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    isComposing,
    key,
  });
  yield* step(() => field().dispatchEvent(event));
  return event.defaultPrevented;
});
const type = (value: string) =>
  step(() => {
    field().value = value;
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const add = Effect.fnUntraced(function* (value: string) {
  yield* type(value);
  yield* press("Enter");
});
const click = (label: string) =>
  step(() =>
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click()
  );
const sent = () =>
  transport.calls.map(
    ({ args }) => (args as { body: { tags?: string[] } }).body.tags
  );

it.live(
  "Teak's suggested tags follow the card's own, without one it already has",
  () =>
    Effect.gen(function* () {
      yield* show(["design"], { aiTags: ["design", "palettes"] });
      const labels = [...document.querySelectorAll("[aria-label]")].map(
        (element) => element.getAttribute("aria-label")
      );
      expect(labels).toEqual([
        "Remove tag design",
        "Keep tag palettes",
        "Remove Teak tag palettes",
        "Add a tag",
      ]);
    })
);

it.live("in Trash the tags can be read but not changed", () =>
  Effect.gen(function* () {
    yield* show(["design"], { aiTags: ["palettes"], readOnly: true });
    expect(document.querySelector("input")).toBeNull();
    expect(document.querySelectorAll("button")).toHaveLength(2);
  })
);

it.live("removing two tags before the card catches up removes both", () =>
  Effect.gen(function* () {
    yield* show(["a", "b", "c"]);
    yield* click("Remove tag c");
    yield* click("Remove tag b");
    expect(sent()).toEqual([["a", "b"], ["a"]]);
  })
);

it.live("Enter and a comma each add a tag, building on the last", () =>
  Effect.gen(function* () {
    yield* show([]);
    yield* add("first");
    expect(field().value).toBe("");
    yield* type("second");
    expect(yield* press(",")).toBe(true);
    expect(sent()).toEqual([["first"], ["first", "second"]]);
  })
);

it.live("a key that confirms IME composition adds nothing", () =>
  Effect.gen(function* () {
    yield* show([]);
    yield* type("さくら");
    expect(yield* press("Enter", true)).toBe(false);
    expect(sent()).toEqual([]);
  })
);

it.live("Backspace in the empty field removes the last tag", () =>
  Effect.gen(function* () {
    yield* show(["a", "b"]);
    yield* type("x");
    expect(yield* press("Backspace")).toBe(false);
    yield* type("");
    expect(yield* press("Backspace")).toBe(true);
    expect(sent()).toEqual([["a"]]);
  })
);

it.live(
  "a tag the card already has, in any case, clears the field and says so",
  () =>
    Effect.gen(function* () {
      yield* show(["Design"]);
      yield* add("  design ");
      expect(sent()).toEqual([]);
      expect(field().value).toBe("");
      expect(notices).toEqual(["Already tagged #Design"]);
    })
);

it.live("keeping a suggested tag adds it to the card's own tags", () =>
  Effect.gen(function* () {
    yield* show(["flowers"], { aiTags: ["botany", "macro"] });
    yield* click("Keep tag macro");
    expect(sent()).toEqual([["flowers", "macro"]]);
  })
);

it.live(
  "a tag longer than 64 characters says why beside the field and keeps what was typed",
  () =>
    Effect.gen(function* () {
      yield* show(["work"]);
      yield* add("a".repeat(65));
      expect(sent()).toEqual([]);
      expect(document.querySelector("[role='alert']")?.textContent).toBe(
        "Each tag must be at most 64 characters"
      );
      expect(notices).toEqual([]);
      expect(field().value).toBe("a".repeat(65));
    })
);

it.live("a card with 100 tags says it is full", () =>
  Effect.gen(function* () {
    yield* show(Array.from({ length: 100 }, (_, index) => `tag${index}`));
    yield* add("one more");
    expect(sent()).toEqual([]);
    expect(document.querySelector("[role='alert']")?.textContent).toBe(
      "A card can have at most 100 tags"
    );
  })
);

it.live(
  "a refused tag is dropped, and what was typed for one card doesn't reach the next",
  () =>
    Effect.gen(function* () {
      transport.onCall(() => Effect.fail(new Error("offline")));
      yield* show(["a"]);
      yield* add("b");
      expect(notices).toHaveLength(1);
      yield* add("c");
      expect(sent()).toEqual([
        ["a", "b"],
        ["a", "c"],
      ]);
      yield* type("half typed");
      yield* show([], { id: "card_b" });
      expect(field().value).toBe("");
    })
);

it.live(
  "Undo removes only the tag that hid the card, keeping a later edit",
  () =>
    Effect.gen(function* () {
      yield* show(["work"]);
      yield* add("secret");
      expect(undo).toBeDefined();
      transport.client.setQueryData(
        cardQueries.card({ id: "card_a" }).queryKey,
        {
          id: "card_a",
          tags: ["work", "secret", "later"],
        } as never
      );
      yield* step(() => undo?.());
      expect(sent().at(-1)).toEqual(["work", "later"]);
    })
);

it.live(
  "Undo after moving to another card restores the hidden card's own tags",
  () =>
    Effect.gen(function* () {
      yield* show(["work"]);
      yield* add("secret");
      yield* show(["other"], { id: "card_b" });
      yield* step(() => undo?.());
      expect(transport.calls.at(-1)?.args).toMatchObject({
        body: { tags: ["work"] },
        params: { cardId: "card_a" },
      });
    })
);

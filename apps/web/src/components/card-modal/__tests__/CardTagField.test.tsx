import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { cardQueries } = await import("@/lib/queries/cards");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { CardTagField } = await import("../CardTagField");

let root: Root | undefined;

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  undo = undefined;
  notices.length = 0;
  transport.reset();
  document.body.replaceChildren();
});

const step = (action: () => void) =>
  act(async () => {
    action();
    await transport.settle();
  });

const show = async (
  tags: string[],
  { aiTags = [], id = "card_a", readOnly = false } = {} as {
    aiTags?: string[];
    id?: string;
    readOnly?: boolean;
  }
) => {
  if (!root) {
    root = createRoot(document.body.appendChild(document.createElement("div")));
  }
  await step(() =>
    root?.render(
      <transport.Provider>
        <EffectView
          component={CardTagField}
          props={{ card: { aiTags, id, isHidden: false, tags }, readOnly }}
        />
      </transport.Provider>
    )
  );
};
const field = () => {
  const input = document.querySelector("input");
  if (!input) {
    throw new Error("No tag field");
  }
  return input;
};
const press = async (key: string, isComposing = false) => {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    isComposing,
    key,
  });
  await step(() => field().dispatchEvent(event));
  return event.defaultPrevented;
};
const type = (value: string) =>
  step(() => {
    field().value = value;
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const add = async (value: string) => {
  await type(value);
  await press("Enter");
};
const click = (label: string) =>
  step(() =>
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)?.click()
  );
const sent = () =>
  transport.calls.map(
    ({ args }) => (args as { body: { tags?: string[] } }).body.tags
  );

test("Teak's suggested tags follow the card's own, without one it already has", async () => {
  await show(["design"], { aiTags: ["design", "palettes"] });
  const labels = [...document.querySelectorAll("[aria-label]")].map((element) =>
    element.getAttribute("aria-label")
  );
  expect(labels).toEqual([
    "Remove tag design",
    "Keep tag palettes",
    "Remove Teak tag palettes",
    "Add a tag",
  ]);
});

test("in Trash the tags can be read but not changed", async () => {
  await show(["design"], { aiTags: ["palettes"], readOnly: true });
  expect(document.querySelector("input")).toBeNull();
  expect(document.querySelectorAll("button")).toHaveLength(2);
});

test("removing two tags before the card catches up removes both", async () => {
  await show(["a", "b", "c"]);
  await click("Remove tag c");
  await click("Remove tag b");
  expect(sent()).toEqual([["a", "b"], ["a"]]);
});

test("Enter and a comma each add a tag, building on the last", async () => {
  await show([]);
  await add("first");
  expect(field().value).toBe("");
  await type("second");
  expect(await press(",")).toBe(true);
  expect(sent()).toEqual([["first"], ["first", "second"]]);
});

test("a key that confirms IME composition adds nothing", async () => {
  await show([]);
  await type("さくら");
  expect(await press("Enter", true)).toBe(false);
  expect(sent()).toEqual([]);
});

test("Backspace in the empty field removes the last tag", async () => {
  await show(["a", "b"]);
  await type("x");
  expect(await press("Backspace")).toBe(false);
  await type("");
  expect(await press("Backspace")).toBe(true);
  expect(sent()).toEqual([["a"]]);
});

test("a tag the card already has, in any case, clears the field and says so", async () => {
  await show(["Design"]);
  await add("  design ");
  expect(sent()).toEqual([]);
  expect(field().value).toBe("");
  expect(notices).toEqual(["Already tagged #Design"]);
});

test("keeping a suggested tag adds it to the card's own tags", async () => {
  await show(["flowers"], { aiTags: ["botany", "macro"] });
  await click("Keep tag macro");
  expect(sent()).toEqual([["flowers", "macro"]]);
});

test("a tag longer than 64 characters says why beside the field and keeps what was typed", async () => {
  await show(["work"]);
  await add("a".repeat(65));
  expect(sent()).toEqual([]);
  expect(document.querySelector("[role='alert']")?.textContent).toBe(
    "Each tag must be at most 64 characters"
  );
  expect(notices).toEqual([]);
  expect(field().value).toBe("a".repeat(65));
});

test("a card with 100 tags says it is full", async () => {
  await show(Array.from({ length: 100 }, (_, index) => `tag${index}`));
  await add("one more");
  expect(sent()).toEqual([]);
  expect(document.querySelector("[role='alert']")?.textContent).toBe(
    "A card can have at most 100 tags"
  );
});

test("a refused tag is dropped, and what was typed for one card doesn't reach the next", async () => {
  transport.onCall(() => Promise.reject(new Error("offline")));
  await show(["a"]);
  await add("b");
  expect(notices).toHaveLength(1);
  await add("c");
  expect(sent()).toEqual([
    ["a", "b"],
    ["a", "c"],
  ]);
  await type("half typed");
  await show([], { id: "card_b" });
  expect(field().value).toBe("");
});

test("Undo removes only the tag that hid the card, keeping a later edit", async () => {
  await show(["work"]);
  await add("secret");
  expect(undo).toBeDefined();
  transport.client.setQueryData(cardQueries.card({ id: "card_a" }).queryKey, {
    id: "card_a",
    tags: ["work", "secret", "later"],
  } as never);
  await step(() => undo?.());
  expect(sent().at(-1)).toEqual(["work", "later"]);
});

test("Undo after moving to another card restores the hidden card's own tags", async () => {
  await show(["work"]);
  await add("secret");
  await show(["other"], { id: "card_b" });
  await step(() => undo?.());
  expect(transport.calls.at(-1)?.args).toMatchObject({
    body: { tags: ["work"] },
    params: { cardId: "card_a" },
  });
});

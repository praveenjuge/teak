import { afterAll, afterEach, expect, jest } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act } = await import("@/__tests__/helpers/page");
const { openHeader, until } = await import("./headerHarness");
afterAll(() => GlobalRegistrator.unregister());

type Header = Effect.Success<ReturnType<typeof openHeader>>;
let header: Header;
const open = Effect.fnUntraced(function* (
  ...first: Parameters<typeof openHeader>
) {
  header = yield* openHeader(...first);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      jest.useRealTimers();
      yield* header.close();
    })
  )
);

const input = () =>
  header.container.querySelector('[role="combobox"]') as HTMLInputElement;
const button = (name: string) =>
  header.container.querySelector<HTMLButtonElement>(
    `button[aria-label="${name}"]`
  );
const menus = () =>
  header.container.querySelectorAll<HTMLElement>(
    'button[aria-haspopup="menu"]'
  );
const options = () =>
  input().getAttribute("aria-expanded") === "true"
    ? [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent
      )
    : [];
const focus = Effect.fnUntraced(function* () {
  yield* act(() => input().focus());
  yield* header.settle();
});
const type = (value: string) =>
  act(() => {
    input().value = value;
    input().dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" })
    );
  });
const press = (key: string, on: () => HTMLElement = input) =>
  act(() => {
    on().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key })
    );
  });

it.live(
  "the search box takes no more than the URL and search backend keep",
  () =>
    Effect.gen(function* () {
      yield* open();
      expect(input().maxLength).toBe(500);
    })
);

it.live("Enter searches the words when no suggestion is highlighted", () =>
  Effect.gen(function* () {
    yield* open();
    yield* type("kestrel");
    yield* press("Enter");
    expect(header.search().keywordTags).toEqual(["kestrel"]);
    expect(header.url().q).toBe("kestrel");
  })
);

it.live(
  "Enter takes the highlighted value of a filter instead of searching",
  () =>
    Effect.gen(function* () {
      yield* open();
      yield* focus();
      yield* type("tag:des");
      expect(options()).toEqual(["design3"]);
      yield* press("Enter");
      expect(header.search().qualifierChips).toEqual(["tag:design"]);
      expect(input().value).toBe("");
      expect(header.url().q).toBe("tag:design");
    })
);

it.live("a picked value keeps the words before it, and only those", () =>
  Effect.gen(function* () {
    yield* open();
    yield* focus();
    yield* type("kestrel tag:des");
    yield* press("Enter");
    expect(input().value).toBe("kestrel");
    expect(header.url().q.split(" ").sort()).toEqual(["kestrel", "tag:design"]);
  })
);

it.live("picking a bare filter goes on to suggest its values", () =>
  Effect.gen(function* () {
    yield* open();
    yield* focus();
    yield* type("ta");
    yield* press("ArrowDown");
    yield* press("Enter");
    expect(input().value).toBe("tag:");
    expect(options()).toEqual(["design3"]);
  })
);

it.live("Escape closes the suggestions and keeps the words", () =>
  Effect.gen(function* () {
    yield* open();
    yield* focus();
    yield* type("tag:des");
    yield* press("Escape");
    expect(options()).toEqual([]);
    yield* press("Escape");
    expect(input().value).toBe("tag:des");
  })
);

it.live("Backspace reaches the chips only from an empty box", () =>
  Effect.gen(function* () {
    yield* open({ q: "kestrel" });
    yield* type("a");
    yield* press("Backspace");
    expect(header.search().keywordTags).toEqual(["kestrel"]);
    yield* type("");
    yield* press("Backspace");
    expect(header.search().keywordTags).toEqual([]);
  })
);

it.live(
  "opening the overflow by keyboard removes only the selected filter",
  () =>
    Effect.gen(function* () {
      yield* open({ q: "one two three four five" });
      const more = menus()[0] as HTMLElement;
      expect(more.textContent).toBe("+2");
      yield* act(() => more.focus());
      yield* press("ArrowDown", () => more);
      const rows = () =>
        document.querySelectorAll<HTMLElement>('[role="menuitem"]');
      yield* until(() => rows().length === 2);
      const last = rows()[1]?.textContent as string;
      yield* act(() => rows()[1]?.click());
      expect(header.search().keywordTags).toHaveLength(4);
      expect(header.search().keywordTags).not.toContain(last);
    })
);

it.live(
  "the View menu shows the filters and the order, and types keep it open",
  () =>
    Effect.gen(function* () {
      yield* open({ sort: "oldest", types: ["audio", "image"] });
      const { container } = header;
      const view = () => menus()[0] as HTMLElement;
      expect(view().getAttribute("aria-label")).toContain("Audio, Image");
      // Pressed before the menu's code is here.
      yield* act(() => view().click());
      yield* until(() => view().getAttribute("aria-expanded") === "true");
      expect(
        container.querySelectorAll("[role=menuitemcheckbox][aria-checked=true]")
      ).toHaveLength(2);
      expect(
        container.querySelector("[role=menuitemradio][aria-checked=true]")
          ?.textContent
      ).toContain("Oldest first");
      expect(
        container.querySelector("[role=menuitemradio][aria-disabled=true]")
          ?.textContent
      ).toContain("Nothing to revisit");
      yield* act(() =>
        container.querySelector<HTMLElement>("[role=menuitemcheckbox]")?.click()
      );
      expect(header.url().types).toHaveLength(3);
      expect(view().getAttribute("aria-expanded")).toBe("true");
      yield* act(() =>
        container.querySelector<HTMLElement>("[role=menuitemradio]")?.click()
      );
      expect(header.url().sort).toBe("newest");
      expect(view().getAttribute("aria-expanded")).toBe("false");
    })
);

it.live(
  "a phone's search takes the focus in the tap, and Cancel clears it",
  () =>
    Effect.gen(function* () {
      yield* open();
      yield* act(() => {
        button("Search")?.click();
      });
      expect(document.activeElement).toBe(input());
      yield* type("kestrel");
      const cancel = [...header.container.querySelectorAll("button")].find(
        ({ textContent }) => textContent === "Cancel"
      );
      yield* act(() => cancel?.click());
      expect(input().value).toBe("");
      expect(button("Search")).not.toBeNull();
    })
);

it.live(
  "someone without a tag summary asks for one, again later if it fails, three times at most",
  () =>
    Effect.gen(function* () {
      yield* open();
      const { transport } = header;
      transport.seed("getTagSummary", { summary: null });
      transport.onCall(() => Effect.fail(new Error("Server Error")));
      jest.useFakeTimers();
      const asked = () =>
        transport.calls.filter(({ path }) => path === "requestTagSummary")
          .length;
      yield* act(() => input().focus());
      yield* header.settle();
      expect(asked()).toBe(1);
      for (const expected of [2, 3, 3]) {
        yield* act(() => jest.advanceTimersByTime(30_000));
        yield* header.settle();
        expect(asked()).toBe(expected);
      }
    })
);

import { afterAll, afterEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { openHeader, until } = await import("./headerHarness");
afterAll(() => GlobalRegistrator.unregister());

type Header = Awaited<ReturnType<typeof openHeader>>;
let header: Header;
const open = async (...first: Parameters<typeof openHeader>) => {
  header = await openHeader(...first);
};
afterEach(async () => {
  jest.useRealTimers();
  await header.close();
});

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
const focus = async () => {
  await act(() => input().focus());
  await header.settle();
};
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

test("the search box takes no more than the URL and search backend keep", async () => {
  await open();
  expect(input().maxLength).toBe(500);
});

test("Enter searches the words when no suggestion is highlighted", async () => {
  await open();
  await type("kestrel");
  await press("Enter");
  expect(header.search().keywordTags).toEqual(["kestrel"]);
  expect(header.url().q).toBe("kestrel");
});

test("Enter takes the highlighted value of a filter instead of searching", async () => {
  await open();
  await focus();
  await type("tag:des");
  expect(options()).toEqual(["design3"]);
  await press("Enter");
  expect(header.search().qualifierChips).toEqual(["tag:design"]);
  expect(input().value).toBe("");
  expect(header.url().q).toBe("tag:design");
});

test("a picked value keeps the words before it, and only those", async () => {
  await open();
  await focus();
  await type("kestrel tag:des");
  await press("Enter");
  expect(input().value).toBe("kestrel");
  expect(header.url().q.split(" ").sort()).toEqual(["kestrel", "tag:design"]);
});

test("picking a bare filter goes on to suggest its values", async () => {
  await open();
  await focus();
  await type("ta");
  await press("ArrowDown");
  await press("Enter");
  expect(input().value).toBe("tag:");
  expect(options()).toEqual(["design3"]);
});

test("Escape closes the suggestions and keeps the words", async () => {
  await open();
  await focus();
  await type("tag:des");
  await press("Escape");
  expect(options()).toEqual([]);
  await press("Escape");
  expect(input().value).toBe("tag:des");
});

test("Backspace reaches the chips only from an empty box", async () => {
  await open({ q: "kestrel" });
  await type("a");
  await press("Backspace");
  expect(header.search().keywordTags).toEqual(["kestrel"]);
  await type("");
  await press("Backspace");
  expect(header.search().keywordTags).toEqual([]);
});

test("opening the overflow by keyboard removes only the selected filter", async () => {
  await open({ q: "one two three four five" });
  const more = menus()[0] as HTMLElement;
  expect(more.textContent).toBe("+2");
  await act(() => more.focus());
  await press("ArrowDown", () => more);
  const rows = () =>
    document.querySelectorAll<HTMLElement>('[role="menuitem"]');
  await until(() => rows().length === 2);
  const last = rows()[1]?.textContent as string;
  await act(() => rows()[1]?.click());
  expect(header.search().keywordTags).toHaveLength(4);
  expect(header.search().keywordTags).not.toContain(last);
});

test("the View menu shows the filters and the order, and types keep it open", async () => {
  await open({ sort: "oldest", types: ["audio", "image"] });
  const { container } = header;
  const view = () => menus()[0] as HTMLElement;
  expect(view().getAttribute("aria-label")).toContain("Audio, Image");
  // Pressed before the menu's code is here.
  await act(() => view().click());
  await until(() => view().getAttribute("aria-expanded") === "true");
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
  await act(() =>
    container.querySelector<HTMLElement>("[role=menuitemcheckbox]")?.click()
  );
  expect(header.url().types).toHaveLength(3);
  expect(view().getAttribute("aria-expanded")).toBe("true");
  await act(() =>
    container.querySelector<HTMLElement>("[role=menuitemradio]")?.click()
  );
  expect(header.url().sort).toBe("newest");
  expect(view().getAttribute("aria-expanded")).toBe("false");
});

test("a phone's search takes the focus in the tap, and Cancel clears it", async () => {
  await open();
  await act(() => {
    button("Search")?.click();
  });
  expect(document.activeElement).toBe(input());
  await type("kestrel");
  const cancel = [...header.container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Cancel"
  );
  await act(() => cancel?.click());
  expect(input().value).toBe("");
  expect(button("Search")).not.toBeNull();
});

test("someone without a tag summary asks for one, again later if it fails, three times at most", async () => {
  await open();
  const { transport } = header;
  transport.seed("getTagSummary", { summary: null });
  transport.onCall(() => Promise.reject(new Error("Server Error")));
  jest.useFakeTimers();
  const asked = () =>
    transport.calls.filter(({ path }) => path === "requestTagSummary").length;
  await act(() => input().focus());
  await header.settle();
  expect(asked()).toBe(1);
  for (const expected of [2, 3, 3]) {
    await act(() => jest.advanceTimersByTime(30_000));
    await header.settle();
    expect(asked()).toBe(expected);
  }
});

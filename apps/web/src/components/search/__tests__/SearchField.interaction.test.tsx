import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SearchBar } = await import("../SearchBar");
const { searchReady } = await import("./until");
afterAll(() => GlobalRegistrator.unregister());

const noop = () => undefined;
const calls = {
  addQualifier: mock((_qualifier: string) => undefined),
  backspace: mock(noop),
  enter: mock((_words: string) => undefined),
};
let root: Root;
let container: HTMLElement;

function Harness({ words }: { words: string }) {
  const [query, setQuery] = useState(words);
  return (
    <SearchBar
      filterTags={[]}
      hexFilters={[]}
      hueFilters={[]}
      keywordTags={[]}
      onAddQualifier={calls.addQualifier}
      onBackspace={calls.backspace}
      onClearAll={noop}
      onEnter={() => calls.enter(query)}
      onRemoveFilter={noop}
      onRemoveHexFilter={noop}
      onRemoveHueFilter={noop}
      onRemoveKeyword={noop}
      onRemoveStyleFilter={noop}
      onRemoveTimeFilter={noop}
      onSearchChange={setQuery}
      searchQuery={query}
      styleFilters={[]}
      suggestionSources={{ tags: [{ count: 3, name: "design" }] }}
    />
  );
}

const input = () =>
  container.querySelector<HTMLInputElement>(
    '[role="combobox"]'
  ) as never as HTMLInputElement;
const options = () =>
  input().getAttribute("aria-expanded") === "true"
    ? [...document.querySelectorAll('[role="option"]')].map(
        (option) => option.textContent
      )
    : [];
const type = (value: string) =>
  act(() => {
    input().value = value;
    input().dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" })
    );
  });
const press = (key: string) =>
  act(() => {
    input().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key })
    );
  });

beforeEach(async () => {
  for (const call of Object.values(calls)) {
    call.mockClear();
  }
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(() => root.render(<Harness words="" />));
  await searchReady(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});

test("Enter searches the words when no suggestion is highlighted", async () => {
  await type("kestrel");
  await press("Enter");
  expect(calls.enter).toHaveBeenCalledWith("kestrel");
  expect(input().value).toBe("kestrel");
});

test("Enter takes the highlighted value of a filter instead of searching", async () => {
  await type("tag:des");
  expect(options()).toEqual(["design3"]);
  await press("Enter");
  expect(calls.addQualifier).toHaveBeenCalledWith("tag:design");
  expect(calls.enter).not.toHaveBeenCalled();
  expect(input().value).toBe("");
});

test("picking a bare filter goes on to suggest its values", async () => {
  await type("ta");
  await press("ArrowDown");
  await press("Enter");
  expect(input().value).toBe("tag:");
  expect(options()).toEqual(["design3"]);
});

test("Escape closes the suggestions and keeps the words", async () => {
  await type("tag:des");
  await press("Escape");
  expect(options()).toEqual([]);
  await press("Escape");
  expect(input().value).toBe("tag:des");
});

test("Backspace reaches the chips only from an empty box", async () => {
  await type("a");
  await press("Backspace");
  expect(calls.backspace).not.toHaveBeenCalled();
  await type("");
  await press("Backspace");
  expect(calls.backspace).toHaveBeenCalledTimes(1);
});

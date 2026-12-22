import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SearchBar } = await import("../SearchBar");
const { searchReady, until } = await import("./until");
afterAll(() => GlobalRegistrator.unregister());

test("opening the overflow by keyboard removes only the selected filter", async () => {
  const remove = mock((_keyword: string) => undefined);
  const noop = () => undefined;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        <SearchBar
          filterTags={[]}
          hexFilters={[]}
          hueFilters={[]}
          keywordTags={["one", "two", "three", "four", "five"]}
          onBackspace={noop}
          onClearAll={noop}
          onEnter={noop}
          onRemoveFilter={noop}
          onRemoveHexFilter={noop}
          onRemoveHueFilter={noop}
          onRemoveKeyword={remove}
          onRemoveStyleFilter={noop}
          onRemoveTimeFilter={noop}
          onSearchChange={noop}
          searchQuery=""
          styleFilters={[]}
        />
      )
    );
    await searchReady(container);
    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]'
    );
    expect(trigger?.textContent).toBe("+2");
    await act(() => {
      trigger?.focus();
      trigger?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
      );
    });
    await until(
      () => document.querySelectorAll('[role="menuitem"]').length === 2
    );
    const rows = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(rows.length).toBe(2);
    expect(rows[1]?.textContent).toBe("five");
    await act(() => rows[1]?.click());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("five");
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});

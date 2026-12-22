import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { SearchBar } = await import("../SearchBar");
const { until } = await import("./until");

const noop = () => undefined;

test("the initial view shows saved filters and a checked order, and type changes keep the choices open", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const trigger = () =>
    host.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
  const toggle = mock(() => undefined);
  const sort = mock(() => undefined);
  const view = (
    <SearchBar
      filterTags={["audio", "image"]}
      hexFilters={[]}
      hueFilters={[]}
      keywordTags={[]}
      onBackspace={noop}
      onClearAll={noop}
      onEnter={noop}
      onRemoveFilter={noop}
      onRemoveHexFilter={noop}
      onRemoveHueFilter={noop}
      onRemoveKeyword={noop}
      onRemoveStyleFilter={noop}
      onRemoveTimeFilter={noop}
      onSearchChange={noop}
      onSortChange={sort}
      onToggleFilter={toggle}
      revisit="empty"
      searchQuery=""
      sort="oldest"
      styleFilters={[]}
    />
  );
  expect(renderToStaticMarkup(view)).toContain("Audio, Image");
  try {
    await act(() => root.render(view));
    // Pressed before the menu's code is here.
    await act(() => trigger()?.click());
    await until(() => trigger()?.getAttribute("aria-expanded") === "true");
    expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
    expect(
      host.querySelectorAll("[role=menuitemcheckbox][aria-checked=true]")
    ).toHaveLength(2);
    expect(
      host.querySelector("[role=menuitemradio][aria-checked=true]")?.textContent
    ).toContain("Oldest first");
    expect(
      host.querySelector("[role=menuitemradio][aria-disabled=true]")
        ?.textContent
    ).toContain("Nothing to revisit");
    await act(() =>
      host.querySelector<HTMLElement>("[role=menuitemcheckbox]")?.click()
    );
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(trigger()?.getAttribute("aria-expanded")).toBe("true");
    await act(() =>
      host.querySelector<HTMLElement>("[role=menuitemradio]")?.click()
    );
    expect(sort).toHaveBeenCalledWith("newest");
    expect(trigger()?.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

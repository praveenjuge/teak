import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { NoSearchResults } = await import("../NoSearchResults");
const { RelatedResultsToggle } = await import("../RelatedResultsToggle");
afterAll(() => GlobalRegistrator.unregister());

test("hydrated results keep suggestions literal, remove the chosen filter and block duplicate saves", async () => {
  const suggestion = "<img src=x>{suggestion}";
  const useSuggestion = mock((_value: string) => undefined);
  const save = mock(() => undefined);
  const remove = mock(() => undefined);
  const toggle = mock((_show: boolean) => undefined);
  const view = (saving: boolean) => (
    <>
      <NoSearchResults
        chips={[
          { key: "tag", label: "#design", onRemove: remove },
          { key: "query", label: "zzz", onRemove: () => undefined },
        ]}
        hasFilters
        onClearAll={() => undefined}
        onSaveAsNote={save}
        onUseSuggestion={useSuggestion}
        query="zzz"
        savingNote={saving}
        suggestion={suggestion}
      />
      <RelatedResultsToggle
        onShowRelatedChange={toggle}
        showRelated={!saving}
      />
    </>
  );
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view(true));
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain(`Did you mean ${suggestion}?`);
  const button = (label: string) => {
    const result = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === label
    );
    if (!result) {
      throw new Error(`Missing ${label}`);
    }
    return result;
  };
  expect(button("Show related").getAttribute("aria-pressed")).toBe("true");
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(() => {
    root = hydrateRoot(container, view(true));
  });
  await act(() => {
    button(suggestion).click();
    button("#design").click();
    button("Save as a note").click();
    button("Show related").click();
  });
  expect(useSuggestion).toHaveBeenCalledWith(suggestion);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
  expect(toggle).toHaveBeenCalledWith(true);
  await act(() => root?.render(view(false)));
  expect(button("Hide related").getAttribute("aria-pressed")).toBe("false");
  await act(() => button("Save as a note").click());
  expect(save).toHaveBeenCalledTimes(1);
  await act(() => root?.unmount());
  container.remove();
});

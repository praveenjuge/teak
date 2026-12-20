import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FolderChooser } = await import("../FolderChooser");
afterAll(() => GlobalRegistrator.unregister());

test("folder picker wraps through Create and leaves Enter to the IME", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const create = mock(() => undefined);
  const choose = mock(() => undefined);
  const folder = {
    id: "folder_1",
    name: "Fonts",
    kind: "manual" as const,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    cardCount: 2,
    rules: null,
    query: null,
    ruleRunId: null,
  };
  await act(() =>
    root.render(
      <FolderChooser
        busy={false}
        canCreate
        description="Pick"
        error={null}
        folders={[folder]}
        loading={false}
        onChoose={choose}
        onClose={() => undefined}
        onCreate={create}
        onQuery={() => undefined}
        query="Fo"
        title="Folders"
      />
    )
  );
  const input = container.querySelector("input");
  if (!input) {
    throw new Error("Missing folder search");
  }
  const press = (key: string, isComposing = false) =>
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          isComposing,
          cancelable: true,
          bubbles: true,
        })
      );
    });
  await press("ArrowUp");
  const active = () =>
    document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
  expect(active()?.textContent).toContain("Create");
  await press("Enter", true);
  expect(create).not.toHaveBeenCalled();
  await press("Enter");
  expect(create).toHaveBeenCalledTimes(1);
  await press("ArrowDown");
  expect(active()?.textContent).toContain("Fonts");
  await press("Enter");
  expect(choose).toHaveBeenCalledWith(folder);
  await act(() => root.unmount());
  container.remove();
});

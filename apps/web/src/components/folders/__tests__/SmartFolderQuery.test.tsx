import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { renderToString } = await import("react-dom/server");
const { hydrateRoot } = await import("react-dom/client");
const { SmartFolderQuery } = await import("../SmartFolderQuery");

test("a saved search keeps exclusions and updates missing folders after hydration", async () => {
  const query = 'folder:Design -tag:draft "open source"';
  const view = (names: string[]) => (
    <SmartFolderQuery folderNames={new Set(names)} inline query={query} />
  );
  const host = document.body.appendChild(document.createElement("div"));
  let root: Root | undefined;
  try {
    host.innerHTML = renderToString(view([]));
    const labels = () =>
      Array.from(host.querySelectorAll("li"), (item) => item.textContent);
    expect(host.querySelector("ul")?.getAttribute("aria-label")).toBe(
      `Search: ${query}`
    );
    expect(labels()).toContain("No folder named Design");
    expect(labels()).toContain("open source");
    expect(labels().some((text) => text?.includes("−notdraft"))).toBe(true);
    await act(() => {
      root = hydrateRoot(host, view([]));
    });
    await act(() => root?.render(view(["design"])));
    expect(labels()).not.toContain("No folder named Design");
    expect(labels().some((text) => text?.includes("Design"))).toBe(true);
    expect(labels().some((text) => text?.includes("−notdraft"))).toBe(true);
  } finally {
    await act(() => root?.unmount());
    host.remove();
  }
});

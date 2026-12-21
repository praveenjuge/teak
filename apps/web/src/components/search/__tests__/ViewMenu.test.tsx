import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ViewMenu } = await import("../ViewMenu");

test("the initial view shows saved filters and a checked order, and type changes keep the choices open", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const toggle = mock(() => undefined);
  const sort = mock(() => undefined);
  const view = (
    <ViewMenu
      activeTypes={["audio", "image"]}
      onSortChange={sort}
      onToggleType={toggle}
      revisit="empty"
      sort="oldest"
    />
  );
  expect(renderToStaticMarkup(view)).toContain("Audio, Image");
  try {
    await act(() => root.render(view));
    await act(async () => {
      host.querySelector("button")?.click();
      await import("../ViewMenuControls");
    });
    await act(() => window.happyDOM.waitUntilComplete());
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
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "true"
    );
    await act(() =>
      host.querySelector<HTMLElement>("[role=menuitemradio]")?.click()
    );
    expect(sort).toHaveBeenCalledWith("newest");
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "false"
    );
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

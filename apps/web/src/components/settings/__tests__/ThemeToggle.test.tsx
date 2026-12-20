import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { AppearanceSettings } = await import("../AppearanceSettings");
afterAll(() => GlobalRegistrator.unregister());

test("changing appearance keeps focus on the selected option and emits once", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const changed = mock(() => undefined);
  const toggle = <AppearanceSettings onThemeChange={changed} />;
  container.innerHTML = renderToString(toggle);
  expect(container.textContent).toContain("Dark");
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(() => {
    root = hydrateRoot(container, toggle);
  });
  await window.happyDOM.waitUntilComplete();
  const dark = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Use dark theme"]'
  );
  if (!dark) {
    throw new Error("Missing dark theme control");
  }
  dark.focus();
  await act(() => dark.click());
  await window.happyDOM.waitUntilComplete();
  expect(document.activeElement).toBe(dark);
  expect(dark.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith("dark");
  await act(() => root?.unmount());
  container.remove();
});

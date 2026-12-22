import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ShortcutTooltip } = await import("../ShortcutTooltip");
await import("../ShortcutTip");

test("keyboard focus shows a button's name and shortcut until it's pressed, and its own handlers still run", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const calls: string[] = [];
  const shown = () => document.querySelector("[data-slot=tooltip-content]");
  try {
    await act(() =>
      root.render(
        <ShortcutTooltip keys={["F"]} label="Focus">
          <button
            onClick={() => calls.push("click")}
            onFocus={() => calls.push("focus")}
            type="button"
          >
            Open
          </button>
        </ShortcutTooltip>
      )
    );
    const button = host.querySelector("button");
    expect(shown()).toBeNull();
    await act(async () => {
      button?.focus();
      await Bun.sleep(20);
    });
    expect(shown()?.textContent).toBe("FocusF");
    expect(shown()?.hasAttribute("data-open")).toBe(true);
    await act(() => button?.click());
    expect(shown()?.hasAttribute("data-open")).toBe(false);
    expect(calls).toEqual(["focus", "click"]);
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
  expect(shown()).toBeNull();
});

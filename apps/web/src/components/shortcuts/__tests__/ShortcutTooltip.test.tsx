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

test("a tooltip that is off stays away until it's turned on", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (disabled: boolean) =>
    act(() =>
      root.render(
        <ShortcutTooltip
          disabled={disabled}
          keys={["G", "E"]}
          label="Travel"
          note="12"
          sequence
        >
          <button type="button">Travel</button>
        </ShortcutTooltip>
      )
    );
  const focus = () =>
    act(async () => {
      host.querySelector("button")?.blur();
      host.querySelector("button")?.focus();
      await Bun.sleep(20);
    });
  try {
    await render(true);
    await focus();
    expect(document.querySelector("[data-slot=tooltip-content]")).toBeNull();
    await render(false);
    await focus();
    expect(
      document.querySelector("[data-slot=tooltip-content]")?.textContent
    ).toBe("Travel12GthenE");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

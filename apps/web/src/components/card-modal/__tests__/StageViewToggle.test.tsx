import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StageViewToggle } = await import("../CardStage");
const { EffectView } = await import("@/__tests__/helpers/EffectView");

test("Preview and Read keep one selected view while arrow keys move focus", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const setView = mock((_view: "preview" | "read") => undefined);
  const render = (view: "preview" | "read") =>
    act(() =>
      root.render(
        <EffectView
          component={StageViewToggle}
          onEmit={(event) => setView(event.view)}
          props={{ view }}
        />
      )
    );
  try {
    await render("preview");
    const group = host.querySelector(
      '[role="group"][aria-label="Preview or read"]'
    );
    expect(group?.getAttribute("aria-keyshortcuts")).toBe("R");
    const [preview, read] = host.querySelectorAll("button");
    expect(preview.textContent).toBe("Preview");
    expect(read.textContent).toBe("Read");
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    expect(read.getAttribute("aria-pressed")).toBe("false");
    await act(() => {
      preview.click();
      preview.focus();
      preview.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      );
    });
    expect(document.activeElement === read).toBe(true);
    expect(setView).not.toHaveBeenCalled();
    await act(() => read.click());
    expect(setView).toHaveBeenCalledWith("read");
    await render("read");
    expect(preview.getAttribute("aria-pressed")).toBe("false");
    expect(read.getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

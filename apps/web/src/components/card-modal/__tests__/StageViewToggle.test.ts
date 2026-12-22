import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { StageViewToggle } = await import("../CardStage");

test("Preview and Read keep one selected view while arrow keys move focus", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = openPage(host);
  const setView = mock((_view: "preview" | "read") => undefined);
  const render = (view: "preview" | "read") =>
    act(() =>
      root.show(draw(StageViewToggle, { view }, (event) => setView(event.view)))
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
    await act(() => root.close());
    host.remove();
  }
});

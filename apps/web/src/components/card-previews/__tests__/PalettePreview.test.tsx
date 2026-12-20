import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterAll(() => GlobalRegistrator.unregister());
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PalettePreview } = await import("../PalettePreview");
const card = {
  type: "palette",
  colors: [{ hex: "#DEB887" }, { hex: "#00FF00" }],
} as ClientCard;

test("a palette menu removes only the swatch where it opened", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const remove = mock((_hex: string) => undefined);
  try {
    await act(() =>
      root.render(<PalettePreview card={card} onRemoveColor={remove} />)
    );
    const second = host.querySelector<HTMLButtonElement>(
      '[aria-label="Copy #00FF00"]'
    );
    expect(second?.style.backgroundColor).toBeTruthy();
    await act(() => {
      second?.dispatchEvent(
        new MouseEvent("contextmenu", {
          button: 2,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    const option = host.querySelector<HTMLElement>('[role="menuitem"]');
    expect(option?.textContent).toBe("Remove color");
    await act(() => option?.click());
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith("#00FF00");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

test("Escape clears the proposed color without adding it or closing the card", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const add = mock(() => Effect.succeed(true));
  try {
    await act(() =>
      root.render(<PalettePreview card={card} onAddColor={add} />)
    );
    const trigger = [...host.querySelectorAll("button")].find(
      (el) => el.textContent === "Add color"
    );
    await act(() => trigger?.click());
    const input = host.querySelector<HTMLInputElement>(
      '[aria-label="Hex code"]'
    );
    if (!input) {
      throw new Error("Missing hex input");
    }
    await act(() => {
      input.value = "ABC123";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const escapeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      input.dispatchEvent(escapeEvent);
    });
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(add).not.toHaveBeenCalled();
    await act(() => trigger?.click());
    expect(
      host.querySelector<HTMLInputElement>('[aria-label="Hex code"]')?.value
    ).toBe("");
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

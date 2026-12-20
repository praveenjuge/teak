import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { CardHighlight } from "@/hooks/useCardHighlights";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { HighlightList } = await import("../HighlightList");
const items = [
  { id: "a", quote: "First", start: 0, end: 5, anchored: true, note: "Note" },
  { id: "b", quote: "Second", start: null, end: null, anchored: false },
] as CardHighlight[];

test("Escape restores the first highlight trigger and the second menu removes only its own quote", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onRemove = mock((_row: CardHighlight) => undefined);
  try {
    await act(() =>
      root.render(
        <HighlightList
          card={{ type: "link" } as ClientCard}
          control={{ items, onRemove }}
        />
      )
    );
    const [first, second] = host.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Highlight actions"]'
    );
    await act(() => first.click());
    expect(first.getAttribute("aria-expanded")).toBe("true");
    const key = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      host.querySelector('[role="menuitem"]')?.dispatchEvent(key);
    });
    expect(key.defaultPrevented).toBe(true);
    expect(document.activeElement === first).toBe(true);
    expect(onRemove).not.toHaveBeenCalled();
    await act(() => second.click());
    expect(second.getAttribute("aria-expanded")).toBe("true");
    await act(() =>
      host.querySelector<HTMLElement>('[role="menuitem"]')?.click()
    );
    expect(onRemove.mock.calls).toEqual([[items[1]]]);
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

test("in Trash only anchored quotes can be opened and none can be removed", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onJump = mock((_id: string) => undefined);
  try {
    await act(() =>
      root.render(
        <HighlightList
          card={{ type: "link", isDeleted: true } as ClientCard}
          control={{ items, onJump, onRemove: mock() }}
        />
      )
    );
    expect(host.textContent).toContain("Waiting for the article…");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await act(() => host.querySelector("button")?.click());
    expect(onJump.mock.calls).toEqual([["a"]]);
  } finally {
    await act(() => root.unmount());
    host.remove();
  }
});

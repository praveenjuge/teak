import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import type { CardProps } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { Card } = await import("./CardView");

const wait = (millis: number) =>
  new Promise((resolve) => setTimeout(resolve, millis));

let root: Root;
let host: HTMLDivElement;
const card = {
  id: "card_123",
  type: "link",
  url: "https://example.com/a",
  content: "Read this",
} as const;
const mount = async (props: Partial<CardProps> = {}) => {
  // A card that takes the focus reads itself, ready to open.
  transport.seed("getCard", null);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(() =>
    root.render(
      <transport.Provider>
        <Card card={card} {...props} />
      </transport.Provider>
    )
  );
};
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  transport.reset();
});
const tile = () => host.querySelector<HTMLElement>("[data-slot=card]")!;
const more = () =>
  host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
const press = (
  key: string,
  target = document.activeElement,
  shiftKey = false
) => {
  target?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
  );
};
const show = async (open: () => void) => {
  await act(async () => {
    open();
    await import("../CardMenu");
  });
  await act(() => wait(40));
  expect(host.querySelector("[role=menu]")).not.toBeNull();
};
test("More and the keyboard context menu share actions, restore focus on Escape and dispatch once", async () => {
  const onAction = mock(() => undefined);
  await mount({ onAction });
  expect(host.querySelector("[role=menu]")).toBeNull();
  await show(() => press("F10", tile(), true));
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
  const entries = host.querySelector("[role=menu]")?.textContent;
  await act(() => press("Escape"));
  expect(host.querySelector("[role=menu]")).toBeNull();
  expect(document.activeElement).toBe(tile());
  await show(() => more().click());
  expect(more().getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("[role=menu]")?.textContent).toBe(entries);
  await act(() => press("x"));
  expect(onAction).toHaveBeenCalledTimes(1);
  expect(onAction).toHaveBeenCalledWith("select", card);
  expect(more().getAttribute("aria-expanded")).toBe("false");
});
test("right-click keeps Deselect available while quick actions are hidden", async () => {
  const onAction = mock(() => undefined);
  await mount({ onAction, isSelectionMode: true, isSelected: true });
  expect(more()).toBeNull();
  await show(() => {
    tile().dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: 10,
        clientY: 10,
      })
    );
  });
  const deselect = [
    ...host.querySelectorAll<HTMLElement>("[role=menuitem]"),
  ].find((el) => el.textContent?.startsWith("Deselect"));
  await act(() => deselect?.click());
  expect(onAction).toHaveBeenCalledWith("select", card);
  expect(host.querySelector("[role=menu]")).toBeNull();
});
test.each([
  ["image/png", true],
  ["image/svg+xml", false],
] as const)(
  "offers copy only for clipboard-compatible images (%s)",
  async (mimeType, available) => {
    await mount({ card: { id: "image_card", type: "image", mimeType } });
    await show(() => more().click());
    expect(host.textContent?.includes("Copy image")).toBe(available);
    await act(() => press("Escape"));
    expect(document.activeElement).toBe(more());
  }
);
test("pressing More again dismisses its menu", async () => {
  await mount();
  await show(() => more().click());
  await act(() => {
    more().dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        pointerType: "mouse",
        isPrimary: true,
      })
    );
  });
  await act(() => more().focus());
  await act(() => more().click());
  expect(host.querySelector("[role=menu]")).toBeNull();
});

test("touch scrolling cancels the hold and a stationary long press opens actions without opening the card", async () => {
  const onClick = mock(() => undefined);
  await mount({ onClick });
  const touch = (type: string, x: number) => {
    tile().dispatchEvent(
      Object.assign(new Event(type, { bubbles: true }), {
        touches: [{ clientX: x, clientY: 42 }],
      })
    );
  };
  touch("touchstart", 5);
  touch("touchmove", 35);
  await act(() => wait(550));
  expect(host.querySelector("[role=menu]")).toBeNull();
  touch("touchstart", 5);
  for (let tries = 0; tries < 40; tries++) {
    await act(() => wait(50));
    if (host.querySelector("[role=menu]")) {
      break;
    }
  }
  expect(host.querySelector("[role=menu]")).not.toBeNull();
  await act(() => tile().click());
  expect(onClick).not.toHaveBeenCalled();
});

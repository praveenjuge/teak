import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { Palette } = await import("../Palette");

const paletteOf = (...hexes: string[]) =>
  ({
    colors: hexes.map((hex) => ({ hex })),
    id: "p1",
    type: "palette",
  }) as ClientCard;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  transport.reset();
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

const step = (action: () => void) =>
  act(async () => {
    action();
    await transport.settle();
  });
const show = (card: ClientCard) =>
  step(() =>
    root.render(
      <transport.Provider>
        <EffectView component={Palette} props={{ card }} />
      </transport.Provider>
    )
  );
const labelled = <E extends HTMLElement>(name: string) =>
  host.querySelector<E>(`[aria-label="${name}"]`);
const addButton = () =>
  [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Add color"
  );
const hexField = () => {
  const field = labelled<HTMLInputElement>("Hex code");
  if (!field) {
    throw new Error("No hex field");
  }
  return field;
};
const type = (value: string) =>
  step(() => {
    hexField().value = value;
    hexField().dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = () =>
  step(() =>
    hexField().form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    )
  );

test("a swatch's menu removes only the swatch where it opened", async () => {
  await show(paletteOf("#DEB887", "#00FF00"));
  const second = labelled("Copy #00FF00");
  expect(second?.style.backgroundColor).toBeTruthy();
  await step(() =>
    second?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        button: 2,
        cancelable: true,
      })
    )
  );
  const option = host.querySelector<HTMLElement>('[role="menuitem"]');
  expect(option?.textContent).toBe("Remove color");
  await step(() => option?.click());
  expect(transport.calls).toHaveLength(1);
  expect(JSON.stringify(transport.calls[0])).toContain("#00FF00");
});

test("Escape clears the proposed color without adding it", async () => {
  await show(paletteOf("#DEB887", "#00FF00"));
  await step(() => addButton()?.click());
  await type("ABC123");
  const escapeKey = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "Escape",
  });
  await step(() => hexField().dispatchEvent(escapeKey));
  expect(escapeKey.defaultPrevented).toBe(true);
  expect(transport.calls).toEqual([]);
  await step(() => addButton()?.click());
  expect(hexField().value).toBe("");
});

test("a color is sent once, and stays typed when it couldn't be saved", async () => {
  let refuse: () => void = () => undefined;
  transport.onCall(
    () =>
      new Promise((_resolve, reject) => {
        refuse = () => reject(new Error("Fixture outage"));
      })
  );
  await show(paletteOf("#DEB887"));
  await step(() => addButton()?.click());
  await type("deb887");
  expect(host.textContent).toContain("#DEB887 is already in this palette");
  await submit();
  expect(transport.calls).toEqual([]);
  await type("abc123");
  await submit();
  await submit();
  expect(transport.calls).toHaveLength(1);
  await step(refuse);
  expect(hexField().value).toBe("abc123");
});

test("a card in Trash can be copied from but not changed", async () => {
  await show({ ...paletteOf("#DEB887", "#00FF00"), isDeleted: true });
  expect(labelled("Copy #DEB887")).not.toBeNull();
  expect(labelled("Remove #DEB887")).toBeNull();
  expect(addButton()).toBeUndefined();
});

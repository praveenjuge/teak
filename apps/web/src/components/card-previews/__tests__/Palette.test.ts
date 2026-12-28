import { afterAll, afterEach, beforeEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { Palette } = await import("../Palette");

const paletteOf = (...hexes: string[]) =>
  ({
    colors: hexes.map((hex) => ({ hex })),
    id: "p1",
    type: "palette",
  }) as ClientCard;

let root: Page;
let host: HTMLElement;

beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = openPage(host, transport.client);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      transport.reset();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const step = (action: () => void) =>
  act(() =>
    Effect.gen(function* () {
      action();
      yield* transport.settle();
    })
  );
const show = (card: ClientCard) =>
  step(() => root.show(draw(Palette, { card })));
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

it.live("a swatch's menu removes only the swatch where it opened", () =>
  Effect.gen(function* () {
    yield* show(paletteOf("#DEB887", "#00FF00"));
    const second = labelled("Copy #00FF00");
    expect(second?.style.backgroundColor).toBeTruthy();
    yield* step(() =>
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
    yield* step(() => option?.click());
    expect(transport.calls).toHaveLength(1);
    expect(JSON.stringify(transport.calls[0])).toContain("#00FF00");
  })
);

it.live("Escape clears the proposed color without adding it", () =>
  Effect.gen(function* () {
    yield* show(paletteOf("#DEB887", "#00FF00"));
    yield* step(() => addButton()?.click());
    yield* type("ABC123");
    const escapeKey = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Escape",
    });
    yield* step(() => hexField().dispatchEvent(escapeKey));
    expect(escapeKey.defaultPrevented).toBe(true);
    expect(transport.calls).toEqual([]);
    yield* step(() => addButton()?.click());
    expect(hexField().value).toBe("");
  })
);

it.live("a color is sent once, and stays typed when it couldn't be saved", () =>
  Effect.gen(function* () {
    let refuse: () => void = () => undefined;
    transport.onCall(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new Error("Fixture outage"));
        })
    );
    yield* show(paletteOf("#DEB887"));
    yield* step(() => addButton()?.click());
    yield* type("deb887");
    expect(host.textContent).toContain("#DEB887 is already in this palette");
    yield* submit();
    expect(transport.calls).toEqual([]);
    yield* type("abc123");
    yield* submit();
    yield* submit();
    expect(transport.calls).toHaveLength(1);
    yield* step(refuse);
    expect(hexField().value).toBe("abc123");
  })
);

it.live("a card in Trash can be copied from but not changed", () =>
  Effect.gen(function* () {
    yield* show({ ...paletteOf("#DEB887", "#00FF00"), isDeleted: true });
    expect(labelled("Copy #DEB887")).not.toBeNull();
    expect(labelled("Remove #DEB887")).toBeNull();
    expect(addButton()).toBeUndefined();
  })
);

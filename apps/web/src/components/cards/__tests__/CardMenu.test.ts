import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { CardProps } from "../types";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { Card } = await import("./CardView");

const wait = (millis: number) => Effect.sleep(millis);

let root: Page;
let host: HTMLDivElement;
const card = {
  id: "card_123",
  type: "link",
  url: "https://example.com/a",
  content: "Read this",
} as const;
const mount = Effect.fnUntraced(function* (props: Partial<CardProps> = {}) {
  // A card that takes the focus reads itself, ready to open.
  transport.seed("getCard", null);
  host = document.body.appendChild(document.createElement("div"));
  root = openPage(host, transport.client);
  yield* act(() => root.show(Card({ card, ...props })));
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      host.remove();
      transport.reset();
    })
  )
);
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
const show = Effect.fnUntraced(function* (open: () => void) {
  yield* act(() =>
    Effect.gen(function* () {
      open();
      yield* Effect.promise(() => import("../CardMenu"));
    })
  );
  yield* act(() => wait(40));
  expect(host.querySelector("[role=menu]")).not.toBeNull();
});
test.each([
  ["image/png", true],
  ["image/svg+xml", false],
] as const)(
  "offers copy only for clipboard-compatible images (%s)",
  (mimeType, available) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          yield* mount({ card: { id: "image_card", type: "image", mimeType } });
          yield* show(() => more().click());
          expect(host.textContent?.includes("Copy image")).toBe(available);
          yield* act(() => press("Escape"));
          expect(document.activeElement).toBe(more());
        })
      )
    )
);
it.live(
  "touch scrolling cancels the hold and a stationary long press opens actions without opening the card",
  () =>
    Effect.gen(function* () {
      const onClick = mock(() => undefined);
      yield* mount({ onClick });
      const touch = (type: string, x: number) => {
        tile().dispatchEvent(
          Object.assign(new Event(type, { bubbles: true }), {
            touches: [{ clientX: x, clientY: 42 }],
          })
        );
      };
      touch("touchstart", 5);
      touch("touchmove", 35);
      yield* act(() => wait(550));
      expect(host.querySelector("[role=menu]")).toBeNull();
      touch("touchstart", 5);
      for (let tries = 0; tries < 40; tries++) {
        yield* act(() => wait(50));
        if (host.querySelector("[role=menu]")) {
          break;
        }
      }
      expect(host.querySelector("[role=menu]")).not.toBeNull();
      yield* act(() => tile().click());
      expect(onClick).not.toHaveBeenCalled();
    })
);

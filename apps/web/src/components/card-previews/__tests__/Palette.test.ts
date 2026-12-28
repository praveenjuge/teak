import { afterAll, afterEach, beforeEach, expect, spyOn } from "bun:test";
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
const { toast } = await import("@/components/ui/toast");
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

it.live(
  "a color with alpha goes by its RGB, and Undo sends its alpha back",
  () =>
    Effect.gen(function* () {
      const success = spyOn(toast, "success");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => success.mockRestore())
      );
      yield* show(paletteOf("#FF000080", "#00FF00"));
      yield* step(() => labelled("Remove #FF000080")?.click());
      expect(transport.calls.map(({ args }) => args)).toEqual([
        { body: { removeColors: ["#FF0000"] }, params: { cardId: "p1" } },
      ]);
      const [message, options] = success.mock.lastCall ?? [];
      expect(message).toBe("Removed #FF0000");
      yield* step(() => options?.action?.onClick(new MouseEvent("click")));
      expect(transport.calls.at(-1)?.args).toEqual({
        body: { addColors: ["#FF000080"] },
        params: { cardId: "p1" },
      });
    })
);

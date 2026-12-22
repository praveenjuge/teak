import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { CardActionsMenu } = await import("../CardActionsMenu");
let root: Page;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.innerHTML = "";
    })
  )
);
const show = Effect.fnUntraced(function* (mobile = false) {
  root = openPage(document.body.appendChild(document.createElement("div")));
  const press = mock((_control: string) => undefined);
  const card = {
    id: "card_menu",
    content: "Example",
    type: "text",
    tags: [],
    aiTags: [],
  } as unknown as ClientCard;
  yield* act(() =>
    root.show(
      draw(
        CardActionsMenu,
        {
          card,
          controls: {
            canCopy: true,
            canDownload: false,
            canFindSimilar: false,
            downloading: false,
            mobile,
            pdf: null,
            refreshing: false,
          },
          trigger: mobile ? "icon" : "cell",
        },
        ({ control }) => press(control)
      )
    )
  );
  const trigger = document.querySelector("button")!;
  yield* act(() => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  return { trigger, press };
});
it.live("a card menu shortcut picks once and closes", () =>
  Effect.gen(function* () {
    const { trigger, press } = yield* show();
    const pin = document.querySelector<HTMLElement>(
      '[role=menuitem][aria-keyshortcuts="P"]'
    )!;
    expect(pin).toBeTruthy();
    yield* act(() => {
      pin.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "p",
          bubbles: true,
          cancelable: true,
        })
      );
    });
    expect(press).toHaveBeenCalledWith("pin");
    expect(press).toHaveBeenCalledTimes(1);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  })
);
it.live("mobile folder picker opens after menu dismissal", () =>
  Effect.gen(function* () {
    const { trigger, press } = yield* show(true);
    const folder = Array.from(
      document.querySelectorAll<HTMLElement>("[role=menuitem]")
    ).find((item) => item.textContent?.toLowerCase().includes("folder"))!;
    yield* act(() => folder.click());
    for (let turn = 0; turn < 100 && !press.mock.calls.length; turn++) {
      yield* act(() =>
        Effect.gen(function* () {
          yield* Effect.sleep(5);
        })
      );
    }
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(press).toHaveBeenCalledTimes(1);
    expect(press).toHaveBeenCalledWith("folder");
  })
);

it.live("Escape closes only the menu without picking a command", () =>
  Effect.gen(function* () {
    const { trigger, press } = yield* show();
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    yield* act(() => {
      trigger.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(press).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  })
);

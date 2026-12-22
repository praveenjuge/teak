import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { CardActionsMenu } = await import("../CardActionsMenu");
let root: Page;
afterEach(async () => {
  await act(() => root.close());
  document.body.innerHTML = "";
});
async function show(mobile = false) {
  root = openPage(document.body.appendChild(document.createElement("div")));
  const press = mock((_control: string) => undefined);
  const card = {
    id: "card_menu",
    content: "Example",
    type: "text",
    tags: [],
    aiTags: [],
  } as unknown as ClientCard;
  await act(() =>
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
  await act(() => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  return { trigger, press };
}
test("a card menu shortcut picks once and closes", async () => {
  const { trigger, press } = await show();
  const pin = document.querySelector<HTMLElement>(
    '[role=menuitem][aria-keyshortcuts="P"]'
  )!;
  expect(pin).toBeTruthy();
  await act(() => {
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
});
test("mobile folder picker opens after menu dismissal", async () => {
  const { trigger, press } = await show(true);
  const folder = Array.from(
    document.querySelectorAll<HTMLElement>("[role=menuitem]")
  ).find((item) => item.textContent?.toLowerCase().includes("folder"))!;
  await act(() => folder.click());
  for (let turn = 0; turn < 100 && !press.mock.calls.length; turn++) {
    await act(async () => {
      await Bun.sleep(5);
    });
  }
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(press).toHaveBeenCalledTimes(1);
  expect(press).toHaveBeenCalledWith("folder");
});

test("Escape closes only the menu without picking a command", async () => {
  const { trigger, press } = await show();
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    trigger.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
  expect(press).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

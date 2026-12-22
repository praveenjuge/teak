import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const FRESH = "https://files.teakvault.com/__images/v1/grid/u/c/a.jpg?sig=new";
const refresh = mock((_args: Record<string, unknown>) =>
  Promise.resolve({ url: FRESH })
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) => refresh(call.args));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { MediaImage } = await import("../MediaImage");

const EXPIRED =
  "https://files.teakvault.com/__images/v1/grid/u/c/a.jpg?sig=old";
let root: Page | undefined;

afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
  refresh.mockClear();
});

async function renderImage() {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(() =>
    root?.show(
      draw(MediaImage, {
        alt: "A fern",
        cardId: "card_1",
        class: "",
        height: 10,
        lazy: false,
        src: EXPIRED,
        width: 10,
      })
    )
  );
  return container;
}

const failToLoad = (container: HTMLElement) =>
  act(async () => {
    container.querySelector("img")?.dispatchEvent(new Event("error"));
    await Promise.resolve();
  });

test("an expired image asks once for a fresh URL of the same rendition", async () => {
  const container = await renderImage();
  await failToLoad(container);

  expect(refresh.mock.calls[0]?.[0]).toEqual({
    body: { rendition: "grid", url: EXPIRED },
    params: { cardId: "card_1" },
  });
  const image = container.querySelector("img");
  expect(image?.getAttribute("src")).toBe(`${FRESH}&teak_retry=1`);
});

test("an image that still fails after the fresh URL goes blank", async () => {
  const container = await renderImage();
  await failToLoad(container);
  await failToLoad(container);

  expect(refresh).toHaveBeenCalledTimes(1);
  expect(container.querySelector("img")).toBeNull();
});

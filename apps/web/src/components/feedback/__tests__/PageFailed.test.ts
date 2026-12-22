import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Cause } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const captured: unknown[][] = [];
mock.module("@teak/shared/clientTelemetry", () => ({
  captureClientException: (...args: unknown[]) => captured.push(args),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { PageFailed } = await import("../PageFailed");

let root: Page | undefined;
afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
  captured.length = 0;
});

const render = async (node: Shown) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container);
  await act(() => root?.show(node));
  return container;
};

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) => element.textContent === name
  );

test("a page that fails says so in place, reports it, and Try again reloads", async () => {
  const reload = mock();
  Object.defineProperty(window.location, "reload", {
    configurable: true,
    value: reload,
  });
  const error = new Error("tags:listTagSummary failed");
  const container = await render(
    draw(PageFailed, { boundary: "app", cause: Cause.fail(error) })
  );

  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "Something went wrong. Please try again.Try again"
  );
  expect(captured).toEqual([[error, { "ui.boundary": "app" }]]);
  await act(async () => button("Try again")?.click());
  expect(reload).toHaveBeenCalledTimes(1);
});

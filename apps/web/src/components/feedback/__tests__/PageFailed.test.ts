import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Cause, Effect } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const captured: unknown[][] = [];
mock.module("@teak/shared/telemetry/clientTelemetry", () => ({
  captureClientException: (...args: unknown[]) => captured.push(args),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { PageFailed } = await import("../PageFailed");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      captured.length = 0;
    })
  )
);

const render = Effect.fnUntraced(function* (node: Shown) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container);
  yield* act(() => root?.show(node));
  return container;
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (element) => element.textContent === name
  );

it.live(
  "a page that fails says so in place, reports it, and Try again reloads",
  () =>
    Effect.gen(function* () {
      const reload = mock();
      Object.defineProperty(window.location, "reload", {
        configurable: true,
        value: reload,
      });
      const error = new Error("tags:listTagSummary failed");
      const container = yield* render(
        draw(PageFailed, { boundary: "app", cause: Cause.fail(error) })
      );

      expect(container.querySelector('[role="alert"]')?.textContent).toBe(
        "Something went wrong. Please try again.Try again"
      );
      expect(captured).toEqual([[error, { "ui.boundary": "app" }]]);
      yield* act(() => Effect.sync(() => button("Try again")?.click()));
      expect(reload).toHaveBeenCalledTimes(1);
    })
);

import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const captured: unknown[][] = [];
mock.module("@teak/shared/telemetry/clientTelemetry", () => ({
  captureClientException: (...args: unknown[]) => captured.push(args),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { testRouter } = await import("@/__tests__/helpers/router");
const { sidebarAtom } = await import("@/lib/sidebarAtom");
const { routerAtom } = await import("@/lib/routerAtom");
const { AppSidebar } = await import("../AppSidebar");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      transport.reset();
      document.body.replaceChildren();
      captured.length = 0;
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const render = Effect.fnUntraced(function* (
  path: string,
  answer: unknown,
  open = true
) {
  transport.seed("listFolders", answer);
  const router = testRouter(path);
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  transport.client.registry.set(routerAtom, router.router);
  transport.client.registry.set(sidebarAtom, {
    isMobile: false,
    isResizing: false,
    open,
    openMobile: false,
    width: 224,
  });
  yield* act(() =>
    Effect.gen(function* () {
      root?.show(draw(AppSidebar, {}));
      yield* transport.settle();
    })
  );
  return router;
});
it.live("folders that fail to load say so, with a way to try again", () =>
  Effect.gen(function* () {
    yield* render("/", new Error("folders:listFolders failed"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't load your folders.Try again"
    );
    expect(captured).toHaveLength(1);
  })
);

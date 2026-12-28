import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

mock.module(
  "../../command-palette/CommandPalette",
  () => new Promise(() => undefined)
);

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { isApplePlatform } = await import("@/lib/platform");
const { testRouter } = await import("@/__tests__/helpers/router");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { routerAtom } = await import("@/lib/routerAtom");
const { LibraryShortcuts, shortcutServices } = await import(
  "../LibraryShortcuts"
);
await import("../ShortcutsSheet");

let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

afterAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => GlobalRegistrator.unregister());
    })
  )
);

const renderShortcuts = Effect.fnUntraced(function* () {
  const transport = yield* Effect.promise(() => createAppTransport());
  const router = testRouter("/tags");
  transport.client.registry.set(routerAtom, router.router);
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* act(() => {
    root?.run(shortcutServices);
    root?.show(draw(LibraryShortcuts, {}));
  });
  return () => router.pathname();
});

const press = (key: string, modifier = false) =>
  act(() =>
    Effect.gen(function* () {
      const apple = isApplePlatform();
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ctrlKey: modifier && !apple,
          key,
          metaKey: modifier && apple,
        })
      );
      yield* Effect.sleep(50);
    })
  );
const sheet = () =>
  document.querySelector("[data-keyboard-shortcuts-dialog][data-open]");

it.live("go-to shortcuts run while the palette is closed", () =>
  Effect.gen(function* () {
    const path = yield* renderShortcuts();
    yield* press("g");
    yield* press("f");
    expect(path()).toBe("/favorites");
  })
);

it.live(
  "keys typed while the palette is still loading stay out of the library",
  () =>
    Effect.gen(function* () {
      const path = yield* renderShortcuts();
      yield* press("k", true);
      yield* press("g");
      yield* press("f");
      expect(path()).toBe("/tags");
    })
);

it.live(
  "? lists the shortcuts, and a shortcut pressed there closes the list first",
  () =>
    Effect.gen(function* () {
      const path = yield* renderShortcuts();
      yield* press("?");
      expect(sheet()?.textContent).toContain("Keyboard shortcuts");
      yield* press("g");
      yield* press("f");
      yield* act(() => Effect.sleep(100));
      expect(sheet()).toBeNull();
      expect(path()).toBe("/favorites");
    })
);

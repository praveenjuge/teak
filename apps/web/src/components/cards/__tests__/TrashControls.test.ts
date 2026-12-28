import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const said: string[] = [];
const say = (message: string) => {
  said.push(message);
};
mock.module("@/components/ui/toast", () => ({
  toast: Object.assign(say, { error: say, success: say }),
}));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EmptyTrashButton } = await import("../TrashControls");
const { runLibraryCommand } = await import("@/lib/libraryCommands");

let root: Page;
const mount = Effect.fnUntraced(function* (count: number) {
  transport.seed("getTrashCount", { count, more: false });
  transport.onCall(() => Effect.succeed({ count, more: false }));
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* act(() => root.show(draw(EmptyTrashButton, {})));
  yield* act(transport.settle);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.replaceChildren();
      transport.reset();
      said.length = 0;
    })
  )
);

const settle = () => act(() => Effect.sleep(40));
const command = Effect.fnUntraced(function* () {
  let ran = false;
  yield* act(() => {
    ran = Effect.runSync(
      Effect.provideService(
        runLibraryCommand("emptyTrash"),
        AtomRegistry.AtomRegistry,
        transport.client.registry
      )
    );
  });
  yield* settle();
  return ran;
});

it.live("Empty Trash asks first, then deletes", () =>
  Effect.gen(function* () {
    yield* mount(3);
    expect(yield* command()).toBe(true);
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("3");
    expect(transport.calls).toEqual([]);
    yield* act(() => [...dialog.querySelectorAll("button")].at(-1)?.click());
    yield* settle();
    expect(transport.calls.map(({ path }) => path)).toEqual(["emptyTrash"]);
    expect(said).toHaveLength(1);
  })
);

it.live("an empty Trash has nothing to ask", () =>
  Effect.gen(function* () {
    yield* mount(0);
    expect(document.querySelector("button")?.disabled).toBe(true);
    expect(yield* command()).toBe(true);
    expect(document.querySelector("[role=alertdialog]")).toBeNull();
    expect(said).toHaveLength(1);
  })
);

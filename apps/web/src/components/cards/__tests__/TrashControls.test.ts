import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
const mount = async (count: number) => {
  transport.seed("getTrashCount", { count, more: false });
  transport.onCall(() => Promise.resolve({ count, more: false }));
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  await act(() => root.show(draw(EmptyTrashButton, {})));
  await act(transport.settle);
};
afterEach(async () => {
  await act(() => root.close());
  document.body.replaceChildren();
  transport.reset();
  said.length = 0;
});

const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
const command = async () => {
  let ran = false;
  await act(() => {
    ran = Effect.runSync(
      Effect.provideService(
        runLibraryCommand("emptyTrash"),
        AtomRegistry.AtomRegistry,
        transport.client.registry
      )
    );
  });
  await settle();
  return ran;
};

test("Empty Trash asks first, then deletes", async () => {
  await mount(3);
  expect(await command()).toBe(true);
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.textContent).toContain("3");
  expect(transport.calls).toEqual([]);
  await act(() => [...dialog.querySelectorAll("button")].at(-1)?.click());
  await settle();
  expect(transport.calls.map(({ path }) => path)).toEqual(["emptyTrash"]);
  expect(said).toHaveLength(1);
});

test("an empty Trash has nothing to ask", async () => {
  await mount(0);
  expect(document.querySelector("button")?.disabled).toBe(true);
  expect(await command()).toBe(true);
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(said).toHaveLength(1);
});

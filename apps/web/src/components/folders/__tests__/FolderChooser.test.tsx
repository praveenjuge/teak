import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

GlobalRegistrator.register({ url: "http://localhost:3000" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/components/ui/EffectView");
const { FolderPicker } = await import("../FolderPicker");
const { CardFoldersDialog } = await import("../CardFoldersDialog");

const folder = (id: string, name: string) => ({
  id,
  name,
  kind: "manual" as const,
  color: null,
  createdAt: 1,
  updatedAt: 1,
  cardCount: 2,
  rules: null,
  query: null,
  ruleRunId: null,
});

let root: Root | undefined;
const show = async (dialog: React.ReactNode) => {
  transport.seed("listFolders", {
    items: [folder("fonts", "Fonts"), folder("maps", "Maps")],
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root?.render(<transport.Provider>{dialog}</transport.Provider>)
  );
  await act(transport.settle);
};
afterEach(async () => {
  await act(() => root?.unmount());
  transport.reset();
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

const field = () => {
  const input = document.querySelector("input");
  if (!input) {
    throw new Error("No folder search");
  }
  return input;
};
const type = (value: string) =>
  act(async () => {
    field().value = value;
    field().dispatchEvent(new InputEvent("input", { bubbles: true }));
    await transport.settle();
  });
const press = (key: string, isComposing = false) =>
  act(async () => {
    field().dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        isComposing,
        cancelable: true,
        bubbles: true,
      })
    );
    await transport.settle();
  });
const click = (text: string) =>
  act(async () => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent?.includes(text))
      ?.click();
    await transport.settle();
  });
const checked = () =>
  [...document.querySelectorAll('[aria-pressed="true"]')].map(
    ({ textContent }) => textContent
  );
const saves = () => transport.calls.map(({ args, path }) => [path, args]);

test("the picker wraps through Create and leaves Enter to the IME", async () => {
  const picked = mock();
  await show(
    <EffectView
      component={FolderPicker}
      onEmit={(event) =>
        event._tag === "Chose" && picked({ id: event.id, name: event.name })
      }
      props={{ count: 2, except: "maps", mode: "add" }}
    />
  );
  expect(document.body.textContent).not.toContain("Maps");
  await type("Fo");
  await press("ArrowUp");
  const active = () =>
    document.getElementById(field().getAttribute("aria-activedescendant") ?? "")
      ?.textContent;
  expect(active()).toContain("Create");
  await press("Enter", true);
  expect(transport.calls).toHaveLength(0);
  transport.onCall(() => Promise.resolve(folder("fo", "Fo")));
  await press("Enter");
  expect(saves()).toEqual([["createFolder", { body: { name: "Fo" } }]]);
  expect(picked).toHaveBeenCalledWith({ id: "fo", name: "Fo" });
});

test("the picker picks the highlighted folder", async () => {
  const picked = mock();
  await show(
    <EffectView
      component={FolderPicker}
      onEmit={(event) =>
        event._tag === "Chose" && picked({ id: event.id, name: event.name })
      }
      props={{ count: 1, except: null, mode: "move" }}
    />
  );
  await press("ArrowDown");
  await press("Enter");
  expect(picked).toHaveBeenCalledWith({ id: "maps", name: "Maps" });
});

const cardFolders = (folderIds: string[]) => (
  <CardFoldersDialog
    cardId="card"
    folderIds={folderIds}
    onOpenChange={() => undefined}
    open
  />
);

test("checking a card's folders saves each change, and a refused one goes back", async () => {
  await show(cardFolders(["fonts"]));
  expect(checked()).toEqual(["Fonts"]);
  await click("Maps");
  expect(checked()).toEqual(["Fonts", "Maps"]);
  transport.onCall(() => Promise.reject(new Error("offline")));
  await click("Fonts");
  expect(checked()).toEqual(["Fonts", "Maps"]);
  expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  expect(saves()).toEqual([
    [
      "setCardFolders",
      { body: { folderIds: ["fonts", "maps"] }, params: { cardId: "card" } },
    ],
    [
      "setCardFolders",
      { body: { folderIds: ["maps"] }, params: { cardId: "card" } },
    ],
  ]);
});

test("a card in as many folders as it can be takes no more", async () => {
  const { MAX_FOLDERS_PER_CARD } = await import("@teak/shared/folders");
  await show(
    cardFolders(
      Array.from({ length: MAX_FOLDERS_PER_CARD }, (_, index) =>
        index === 0 ? "fonts" : `other-${index}`
      )
    )
  );
  await click("Maps");
  expect(transport.calls).toHaveLength(0);
  expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  await click("Fonts");
  expect(transport.calls).toHaveLength(1);
});

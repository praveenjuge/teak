import { afterAll, afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { FolderPicker } = await import("../FolderPicker");
const { CardFolders } = await import("../CardFolders");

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

let root: Page | undefined;
const show = Effect.fnUntraced(function* (dialog: Shown) {
  transport.seed("listFolders", {
    items: [folder("fonts", "Fonts"), folder("maps", "Maps")],
  });
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* act(() => root?.show(dialog));
  yield* act(transport.settle);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      transport.reset();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const field = () => {
  const input = document.querySelector("input");
  if (!input) {
    throw new Error("No folder search");
  }
  return input;
};
const type = (value: string) =>
  act(() =>
    Effect.gen(function* () {
      field().value = value;
      field().dispatchEvent(new InputEvent("input", { bubbles: true }));
      yield* transport.settle();
    })
  );
const press = (key: string, isComposing = false) =>
  act(() =>
    Effect.gen(function* () {
      field().dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          isComposing,
          cancelable: true,
          bubbles: true,
        })
      );
      yield* transport.settle();
    })
  );
const click = (text: string) =>
  act(() =>
    Effect.gen(function* () {
      [...document.querySelectorAll("button")]
        .find(({ textContent }) => textContent?.includes(text))
        ?.click();
      yield* transport.settle();
    })
  );
const checked = () =>
  [...document.querySelectorAll('[aria-pressed="true"]')].map(
    ({ textContent }) => textContent
  );
const saves = () => transport.calls.map(({ args, path }) => [path, args]);

it.live("the picker wraps through Create and leaves Enter to the IME", () =>
  Effect.gen(function* () {
    const picked = mock();
    yield* show(
      draw(
        FolderPicker,
        { count: 2, except: "maps", mode: "add" },
        (event) =>
          event._tag === "Chose" && picked({ id: event.id, name: event.name })
      )
    );
    expect(document.body.textContent).not.toContain("Maps");
    yield* type("Fo");
    yield* press("ArrowUp");
    const active = () =>
      document.getElementById(
        field().getAttribute("aria-activedescendant") ?? ""
      )?.textContent;
    expect(active()).toContain("Create");
    yield* press("Enter", true);
    expect(transport.calls).toHaveLength(0);
    transport.onCall(() => Effect.succeed(folder("fo", "Fo")));
    yield* press("Enter");
    expect(saves()).toEqual([["createFolder", { body: { name: "Fo" } }]]);
    expect(picked).toHaveBeenCalledWith({ id: "fo", name: "Fo" });
  })
);

it.live("the picker picks the highlighted folder", () =>
  Effect.gen(function* () {
    const picked = mock();
    yield* show(
      draw(
        FolderPicker,
        { count: 1, except: null, mode: "move" },
        (event) =>
          event._tag === "Chose" && picked({ id: event.id, name: event.name })
      )
    );
    yield* press("ArrowDown");
    yield* press("Enter");
    expect(picked).toHaveBeenCalledWith({ id: "maps", name: "Maps" });
  })
);

const cardFolders = (folderIds: string[]) =>
  draw(CardFolders, { cardId: "card", folderIds });

it.live(
  "checking a card's folders saves each change, and a refused one goes back",
  () =>
    Effect.gen(function* () {
      yield* show(cardFolders(["fonts"]));
      expect(checked()).toEqual(["Fonts"]);
      yield* click("Maps");
      expect(checked()).toEqual(["Fonts", "Maps"]);
      transport.onCall(() => Effect.fail(new Error("offline")));
      yield* click("Fonts");
      expect(checked()).toEqual(["Fonts", "Maps"]);
      expect(
        document.querySelector('[role="alert"]')?.textContent
      ).toBeTruthy();
      expect(saves()).toEqual([
        [
          "setCardFolders",
          {
            body: { folderIds: ["fonts", "maps"] },
            params: { cardId: "card" },
          },
        ],
        [
          "setCardFolders",
          { body: { folderIds: ["maps"] }, params: { cardId: "card" } },
        ],
      ]);
    })
);

it.live("a card in as many folders as it can be takes no more", () =>
  Effect.gen(function* () {
    const { MAX_FOLDERS_PER_CARD } = yield* Effect.promise(
      () => import("@teak/shared/cards/folders")
    );
    yield* show(
      cardFolders(
        Array.from({ length: MAX_FOLDERS_PER_CARD }, (_, index) =>
          index === 0 ? "fonts" : `other-${index}`
        )
      )
    );
    yield* click("Maps");
    expect(transport.calls).toHaveLength(0);
    expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    yield* click("Fonts");
    expect(transport.calls).toHaveLength(1);
  })
);

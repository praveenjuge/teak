import { afterAll, afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page, Shown } from "@/__tests__/helpers/page";

GlobalRegistrator.register({ url: "http://localhost:3000" });
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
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

const click = (text: string) =>
  act(() =>
    Effect.gen(function* () {
      [...document.querySelectorAll("button")]
        .find(({ textContent }) => textContent?.includes(text))
        ?.click();
      yield* transport.settle();
    })
  );
const cardFolders = (folderIds: string[]) =>
  draw(CardFolders, { cardId: "card", folderIds });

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

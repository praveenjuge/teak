import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  appPath,
  composerOf,
  gotoApp,
  newNote,
  noteWindow,
} from "../helpers/app";
import { shakyConnection } from "../helpers/connection";
import { markProcessing } from "../helpers/processing";
import { setOnline } from "../helpers/page-hooks";
import { type Browser, pageIdle } from "../helpers/test";
import { expect, test } from "./fixtures";

const OFFLINE_NOTICE = "You're offline. Changes will save when you reconnect.";

interface KeptCard {
  folderIds?: string[];
  isFavorited?: boolean;
  processingStatus?: { metadata?: { status?: string } };
}

/**
 * The card in the browser's own copy of the library, or null until the copy
 * is whole and has it. The page may have kept the card as it was made, so
 * wait for the change a test needs, not only for the card.
 */
const keptCard = async (
  browser: Browser,
  cardId: string
): Promise<KeptCard | null> => {
  const kept = await browser.evaluate(async (id: string) => {
    const databases = await indexedDB.databases();
    const name = databases.find((database) =>
      database.name?.startsWith("teak-library-")
    )?.name;
    if (!name) {
      return "null";
    }
    return new Promise<string>((resolve) => {
      const opening = indexedDB.open(name);
      opening.onerror = () => resolve("null");
      opening.onsuccess = () => {
        const database = opening.result;
        const read = database.transaction(["sync", "cards"]);
        const whole = read.objectStore("sync").count();
        const row = read.objectStore("cards").get(id);
        read.oncomplete = () => {
          database.close();
          resolve(
            JSON.stringify(whole.result > 0 ? (row.result?.card ?? null) : null)
          );
        };
      };
    });
  }, cardId);
  return JSON.parse(kept) as KeptCard | null;
};

test("the offline notice shows while the connection is down and goes on reconnecting", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(composerOf(screen)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0)
      );

      yield* setOnline(browser, false);
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible()
      );
      // It stays for as long as the browser is offline, across pages.
      yield* Effect.promise(() =>
        screen
          .getByRole("navigation", "Menu")
          .getByRole("link", "Favorites")
          .click()
      );
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(appPath("/favorites"))
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible()
      );

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0)
      );
    })
  ));

test("a card favorited or archived while offline changes at once and saves on reconnecting", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const run = Date.now();
      const liked = `Offline favorite ${run}`;
      const put = `Offline archive ${run}`;
      const likedId = yield* library.create(liked);
      const putId = yield* library.create(put);
      const card = (title: string) =>
        screen.getByRole("button", `Text: ${title}`, { exact: false });

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(card(liked)).toBeVisible({ timeout: 30_000 })
      );
      // The device's journal opens on its own, a moment after the page.
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() =>
              indexedDB
                .databases()
                .then((all) =>
                  all.some(({ name }) => name?.startsWith("teak-sync-"))
                )
            )
          )
          .toBe(true)
      );

      // The network itself stays up here, so a write that tries it is refused.
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/bulk", (route) => route.abort())
      );
      yield* setOnline(browser, false);
      yield* Effect.promise(() => card(liked).focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => card(put).focus());
      yield* Effect.promise(() => browser.keyboard.press("e"));
      yield* Effect.promise(() => expect(card(put)).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(screen.getByText("Couldn't", { exact: false })).toHaveCount(0)
      );

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              Promise.all([
                library.client.cards.get(likedId),
                library.client.cards.get(putId),
              ]).then(([first, second]) => [
                first.isFavorited,
                second.isArchived,
              ]),
            { timeout: 30_000 }
          )
          .toEqual([true, true])
      );
    })
  ));

/** Sockets that sync close at once until the page's `syncs` is set. */
const holdSync = () => {
  window.WebSocket = class extends WebSocket {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      if (
        String(args[0]).includes("/sync") &&
        !document.documentElement.dataset.syncs
      ) {
        this.close();
      }
    }
  };
};

test("cards pinned and unpinned while offline keep their place until they sync", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const run = Date.now();
      const pinned = `Offline pin ${run}`;
      const unpinned = `Offline unpin ${run}`;
      yield* library.create(pinned);
      const wasPinned = yield* library.create(unpinned);
      yield* Effect.promise(() =>
        library.client.cards.setPinned(wasPinned, true)
      );
      const card = (title: string) =>
        screen.getByRole("button", `Text: ${title}`, { exact: false });
      const inRow = (title: string) =>
        screen
          .getByRole("region", "Pinned")
          .getByRole("button", `Text: ${title}`, { exact: false });
      const inPlace = Effect.promise(async () => {
        await expect(inRow(pinned)).toHaveCount(1);
        await expect(card(pinned)).toHaveCount(1);
        await expect(inRow(unpinned)).toHaveCount(0);
        await expect(card(unpinned)).toHaveCount(1);
      });

      yield* Effect.promise(() => browser.addInitScript(holdSync));
      const turn = yield* shakyConnection(browser);
      let rowReads = 0;
      yield* Effect.promise(() =>
        browser.route(/\/v1\/cards\?.*pinned=true/u, async (route) => {
          const answer = await route.fetch();
          await route.fulfill({
            body: await answer.body(),
            headers: answer.headers,
            status: answer.status,
          });
          rowReads += 1;
        })
      );
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(inRow(unpinned)).toBeVisible({ timeout: 30_000 })
      );
      yield* turn(false);
      for (const title of [pinned, unpinned]) {
        yield* Effect.promise(() => card(title).focus());
        yield* Effect.promise(() => browser.keyboard.press("p"));
      }
      yield* inPlace;

      const before = rowReads;
      yield* turn(true);
      yield* Effect.promise(() =>
        expect.poll(() => rowReads, { timeout: 30_000 }).toBeGreaterThan(before)
      );
      yield* pageIdle(browser);
      yield* inPlace;

      yield* Effect.promise(() =>
        browser.evaluate(() => {
          document.documentElement.dataset.syncs = "yes";
          return null;
        })
      );
      yield* turn(false);
      yield* turn(true);
      yield* Effect.promise(() =>
        expect
          .poll(
            async () =>
              (await library.client.cards.pinned()).items.map(
                ({ content }) => content
              ),
            { timeout: 30_000 }
          )
          .toEqual([pinned])
      );
      yield* inPlace;
    })
  ));

test("a note saved while offline shows at once, stays across pages, and arrives on reconnecting", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = `Offline note ${Date.now()}`;
      const note = screen.getByText(text);
      const menu = screen.getByRole("navigation", "Menu");
      yield* library.create(`Before ${text}`);
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(composerOf(screen)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() =>
              indexedDB
                .databases()
                .then((all) =>
                  ["teak-sync-", "teak-library-"].every((prefix) =>
                    all.some(({ name }) => name?.startsWith(prefix))
                  )
                )
            )
          )
          .toBe(true)
      );

      yield* setOnline(browser, false);
      yield* newNote({ browser, screen });
      yield* Effect.promise(() => browser.keyboard.type(text));
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      yield* Effect.promise(() => expect(note).toBeVisible());
      yield* Effect.promise(() => menu.getByRole("link", "Favorites").click());
      yield* Effect.promise(() => expect(note).toHaveCount(0));
      yield* Effect.promise(() => menu.getByRole("link", "Everything").click());
      yield* Effect.promise(() => expect(note).toBeVisible());

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              library.client.cards
                .list({ limit: 10 })
                .then(
                  ({ items }) =>
                    items.filter(({ title }) => title === text).length
                ),
            { timeout: 30_000 }
          )
          .toBe(1)
      );
    })
  ));

test("a card, a folder and an empty Archive open for the first time while offline", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = `Offline read ${Date.now()}`;
      const folder = `Offline folder ${Date.now()}`;
      const menu = screen.getByRole("navigation", "Menu");
      const card = screen.getByRole("button", `Text: ${text}`, {
        exact: false,
      });
      const cardId = yield* library.create(text);
      const { id: folderId } = yield* Effect.promise(() =>
        library.client.folders.create({ name: folder })
      );
      yield* Effect.promise(() =>
        library.client.folders.addCards(folderId, [cardId])
      );
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(card).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(menu.getByRole("link", folder, { exact: false })).toBeVisible()
      );
      // The page gets ready on its own, without a card pointed at.
      yield* Effect.promise(() =>
        expect
          .poll(
            async () =>
              (await keptCard(browser, cardId))?.folderIds?.includes(folderId),
            { timeout: 30_000 }
          )
          .toBe(true)
      );
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              browser.evaluate(() =>
                ["OpenCard", "EmptyLibrary"].map((part) =>
                  performance
                    .getEntriesByType("resource")
                    .some(({ name }) => name.includes(`/${part}`))
                )
              ),
            { timeout: 30_000 }
          )
          .toEqual([true, true])
      );

      // Nothing more arrives: neither the app's code nor its data.
      yield* Effect.promise(() =>
        browser.route(/\/(?:assets|src|node_modules|v1)\//u, (route) =>
          route.abort()
        )
      );
      yield* setOnline(browser, false);

      yield* Effect.promise(() => card.click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Details")).toBeVisible()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        menu.getByRole("link", folder, { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", folder)).toBeVisible()
      );
      yield* Effect.promise(() => expect(card).toBeVisible());
      yield* Effect.promise(() => menu.getByRole("link", "Archive").click());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Nothing archived", { exact: false })
        ).toBeVisible()
      );
    })
  ));

test("a list with a card still processing opens while offline", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = `Offline processing ${Date.now()}`;
      const id = yield* library.create(text);
      yield* library.waitForProcessing([id]);
      yield* Effect.promise(() => library.client.cards.setFavorite(id, true));
      // The browser's own copy of the library holds it as still processing.
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/changes?**", (route) =>
          runSpec(
            Effect.gen(function* () {
              const { headers, method, url } = route.request;
              const response = yield* Effect.promise(() =>
                fetch(url, { headers, method })
              );
              const answer: unknown = yield* Effect.promise(() =>
                response.json()
              );
              yield* Effect.promise(() =>
                route.fulfill({
                  status: response.status,
                  json: markProcessing(answer, id) as never,
                })
              );
            })
          )
        )
      );
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect
          .poll(
            async () => {
              const card = await keptCard(browser, id);
              return [card?.isFavorited, card?.processingStatus?.metadata];
            },
            { timeout: 30_000 }
          )
          .toEqual([true, { status: "pending" }])
      );
      yield* Effect.promise(() =>
        browser.route(/\/v1\//u, (route) => route.abort())
      );
      yield* setOnline(browser, false);

      yield* Effect.promise(() =>
        screen
          .getByRole("navigation", "Menu")
          .getByRole("link", "Favorites")
          .click()
      );
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(appPath("/favorites"))
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Text: ${text}`, { exact: false })
        ).toBeVisible()
      );
    })
  ));

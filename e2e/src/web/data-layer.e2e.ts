import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { markProcessing } from "../helpers/processing";
import type { Browser, Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

// How the web app's data layer (apps/web/src/lib/appQueries.ts) behaves on
// the wire: an edit shows before the server answers and goes back if the
// write fails, writes reach the server in the order they were made, and a
// card still processing is read again until it settles.

const BULK = "**/v1/cards/bulk";
const SEARCH = "**/v1/cards/library?**";

interface HeldWrite {
  fail: () => void;
  send: () => void;
}

const holdWrites = Effect.fnUntraced(function* (browser: Browser) {
  const held: HeldWrite[] = [];
  yield* Effect.promise(() =>
    browser.route(BULK, (route: WebRoute) =>
      runSpec(
        Effect.gen(function* () {
          const decided = yield* Effect.callback<"fail" | "send">((resume) => {
            held.push({
              fail: () => resume(Effect.succeed("fail")),
              send: () => resume(Effect.succeed("send")),
            });
          });
          yield* Effect.promise(() =>
            decided === "send"
              ? route.continue()
              : route.fulfill({
                  status: 500,
                  json: { code: "INTERNAL", error: "Something went wrong" },
                })
          );
        })
      )
    )
  );
  return held;
});

const cardNamed = (screen: Screen, title: string) =>
  screen.getByRole("button", `Text: ${title}`, { exact: false });

const expectFavoritedOnScreen = Effect.fnUntraced(function* (
  { browser, screen }: { browser: Browser; screen: Screen },
  title: string,
  favorited: boolean
) {
  yield* Effect.promise(() => cardNamed(screen, title).secondaryTap());
  yield* Effect.promise(() => expect(screen.getByRole("menu")).toBeVisible());
  const unfavorite = screen.getByRole("menuitem", "Unfavorite", {
    exact: false,
  });
  yield* Effect.promise(() =>
    favorited
      ? expect(unfavorite).toBeVisible()
      : expect(unfavorite).toHaveCount(0)
  );
  yield* Effect.promise(() => browser.keyboard.press("Escape"));
});

test("a favorite shows before the server answers, and goes back when the write fails", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const title = `Optimistic favorite ${Date.now()}`;
      const id = yield* library.create(title);
      yield* library.waitForProcessing([id]);
      const favoritedOnServer = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(id)).pipe(
            Effect.map((value) => Boolean(value.isFavorited))
          )
        );

      yield* gotoApp(browser, "/");
      const card = cardNamed(screen, title);
      yield* Effect.promise(() =>
        expect(card).toBeVisible({ timeout: 30_000 })
      );

      const held = yield* holdWrites(browser);

      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => expect.poll(() => held.length).toBe(1));
      yield* expectFavoritedOnScreen({ browser, screen }, title, true);
      expect(yield* Effect.promise(() => favoritedOnServer())).toBe(false);
      held[0]?.send();
      yield* Effect.promise(() =>
        expect.poll(favoritedOnServer, { timeout: 15_000 }).toBe(true)
      );

      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => expect.poll(() => held.length).toBe(2));
      yield* expectFavoritedOnScreen({ browser, screen }, title, false);
      held[1]?.fail();
      yield* expectFavoritedOnScreen({ browser, screen }, title, true);
      expect(yield* Effect.promise(() => favoritedOnServer())).toBe(true);
    })
  ));

test("writes reach the server one at a time, in the order they were made", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const title = `Ordered writes ${Date.now()}`;
      const id = yield* library.create(title);
      yield* library.waitForProcessing([id]);
      const favoritedOnServer = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(id)).pipe(
            Effect.map((value) => Boolean(value.isFavorited))
          )
        );

      yield* gotoApp(browser, "/");
      const card = cardNamed(screen, title);
      yield* Effect.promise(() =>
        expect(card).toBeVisible({ timeout: 30_000 })
      );

      const sent = yield* holdWrites(browser);

      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => expect.poll(() => sent.length).toBe(1));
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* expectFavoritedOnScreen({ browser, screen }, title, false);
      yield* Effect.sleep(1500);
      expect(sent.length).toBe(1);

      sent[0]?.send();
      yield* Effect.promise(() =>
        expect.poll(() => sent.length, { timeout: 15_000 }).toBe(2)
      );
      sent[1]?.send();
      yield* Effect.promise(() =>
        expect.poll(favoritedOnServer, { timeout: 15_000 }).toBe(false)
      );

      yield* Effect.sleep(3000);
      yield* expectFavoritedOnScreen({ browser, screen }, title, false);
      expect(yield* Effect.promise(() => favoritedOnServer())).toBe(false);
    })
  ));

test("a card still processing reads again until it settles, then stops", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const run = Date.now();
      const before = `Processing before ${run}`;
      const after = `Processing after ${run}`;
      const id = yield* library.create(before);
      yield* library.waitForProcessing([id]);

      // The browser's grid reads see the card as still processing until the
      // test says it's done.
      const card: { processing: boolean } = { processing: true };
      let reads = 0;
      const answerAsProcessing = (route: WebRoute) =>
        runSpec(
          Effect.gen(function* () {
            const { headers, method, postData, url } = route.request;
            const response = yield* Effect.promise(() =>
              fetch(url, { body: postData, headers, method })
            );
            const answer: unknown = yield* Effect.promise(() =>
              response.json()
            );
            yield* Effect.promise(() =>
              route.fulfill({
                status: response.status,
                json: (card.processing
                  ? markProcessing(answer, id)
                  : answer) as never,
              })
            );
          })
        );
      yield* Effect.promise(() =>
        browser.route(SEARCH, (route) =>
          runSpec(
            Effect.gen(function* () {
              reads += 1;
              yield* Effect.promise(() => answerAsProcessing(route));
            })
          )
        )
      );
      yield* Effect.promise(() =>
        browser.route(`**/v1/cards/${id}?**`, answerAsProcessing)
      );
      // The browser's own copy of the library hears the same.
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/changes?**", answerAsProcessing)
      );
      // Live changes bring the card itself, which no route can answer for: ask
      // for its id alone.
      yield* Effect.promise(() =>
        browser.addInitScript(() => {
          const { send } = WebSocket.prototype;
          WebSocket.prototype.send = function (data) {
            send.call(
              this,
              typeof data === "string"
                ? data.replace('"cards":true', '"cards":false')
                : data
            );
          };
        })
      );

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(cardNamed(screen, before)).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() =>
        library.client.cards.update(id, { content: after })
      );
      yield* Effect.promise(() =>
        expect(cardNamed(screen, after)).toBeVisible({ timeout: 15_000 })
      );

      // Until the edit's own processing is over and heard of: news of a settled
      // card would end the work by itself, with nothing left to read again.
      yield* library.waitForProcessing([id]);
      yield* Effect.sleep(3000);

      card.processing = false;
      const settledFrom = reads;
      yield* Effect.promise(() =>
        expect
          .poll(() => reads, { timeout: 35_000 })
          .toBeGreaterThan(settledFrom)
      );
      yield* Effect.sleep(2000);
      const quietFrom = reads;
      yield* Effect.sleep(8000);
      expect(reads - quietFrom).toBe(0);
    })
  ));

test("the first page load comes with the library already in it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const title = `Server rendered ${Date.now()}`;
      const id = yield* library.create(title);
      yield* library.waitForProcessing([id]);

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(cardNamed(screen, title)).toBeVisible({ timeout: 30_000 })
      );

      // The HTML the server sends for a fresh load already holds the card, with
      // no loading placeholder for the browser to swap out. The server waits only
      // briefly for its reads, so a busy machine can miss one load; it reloads.
      const serverRendered = () =>
        browser.evaluate(async (expected) => {
          const response = await fetch("/", { credentials: "same-origin" });
          const html = await response.text();
          return (
            html.includes(expected) &&
            !html.includes('aria-label="Loading cards"')
          );
        }, title);
      yield* Effect.promise(() =>
        expect.poll(serverRendered, { timeout: 30_000 }).toBe(true)
      );
    })
  ));

test("a change made elsewhere shows without reading the account, folders or changes", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const run = Date.now();
      const after = `Told live after ${run}`;
      const id = yield* library.create(`Told live before ${run}`);
      yield* library.waitForProcessing([id]);
      const { id: folderId } = yield* Effect.promise(() =>
        library.client.folders.create({ name: `Live ${run}` })
      );
      yield* gotoApp(browser, `/f/${folderId}`);
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", `Live ${run}`)).toBeVisible({
          timeout: 30_000,
        })
      );
      // Past the page's own first reads and the copy of the library.
      yield* Effect.sleep(3000);

      const reads: string[] = [];
      for (const path of ["me", "folders", "folders/*", "cards/changes?**"]) {
        yield* Effect.promise(() =>
          browser.route(`**/v1/${path}`, (route: WebRoute) => {
            reads.push(route.request.url);
            return route.continue();
          })
        );
      }
      yield* Effect.promise(() =>
        library.client.folders.addCards(folderId, [id])
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("1 card")).toBeVisible({ timeout: 15_000 })
      );
      yield* Effect.promise(() =>
        library.client.cards.update(id, { content: after })
      );
      yield* Effect.promise(() =>
        expect(cardNamed(screen, after)).toBeVisible({ timeout: 15_000 })
      );
      yield* library.waitForProcessing([id]);
      yield* Effect.sleep(1000);
      expect(reads).toEqual([]);
    })
  ));

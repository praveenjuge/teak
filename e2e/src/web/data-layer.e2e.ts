import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { eventually, until } from "../effect/waits";
import { gotoApp } from "../helpers/app";
import { markProcessing } from "../helpers/processing";
import { type Browser, pageIdle, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

// How the web app's data layer (apps/web/src/lib/appQueries.ts) behaves on
// the wire: an edit shows before the server answers and goes back if the
// write fails, writes reach the server in the order they were made, and a
// card still processing is read again until it settles.

const BULK = "**/v1/cards/bulk";
/** Longer than the app waits between reads of a card still processing. */
const POLL_MS = 16_000;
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

/** Waits until the page starts no read and waits for none. */
const readsEnd = (browser: Browser, counts: () => number[]) =>
  eventually(
    "the reads to end",
    Effect.gen(function* () {
      const from = counts();
      yield* pageIdle(browser);
      yield* pageIdle(browser);
      expect(counts()).toEqual(from);
      expect(new Set(from).size).toBe(1);
    })
  );

/** Counts the live connections that came up: each reads everything again. */
const countConnections = (browser: Browser) =>
  Effect.promise(() =>
    browser.addInitScript(() => {
      const page = globalThis as { teakConnections?: number };
      page.teakConnections = 0;
      const { WebSocket: Bare } = globalThis;
      globalThis.WebSocket = class extends Bare {
        constructor(...args: ConstructorParameters<typeof Bare>) {
          super(...args);
          this.addEventListener("message", ({ data }) => {
            if (String(data).includes('"resync":true')) {
              page.teakConnections = (page.teakConnections ?? 0) + 1;
            }
          });
        }
      };
    })
  ).pipe(
    Effect.as(
      Effect.promise(() =>
        browser.evaluate(
          () =>
            (globalThis as { teakConnections?: number }).teakConnections ?? 0
        )
      )
    )
  );

const cardNamed = (screen: Screen, title: string) =>
  screen.getByRole("button", `Text: ${title}`, { exact: false });

const expectFavoritedOnScreen = Effect.fnUntraced(function* (
  { browser, screen }: { browser: Browser; screen: Screen },
  title: string,
  favorited: boolean
) {
  yield* Effect.promise(() => cardNamed(screen, title).secondaryTap());
  yield* Effect.promise(() => expect(screen.getByRole("menu")).toBeVisible());
  const favorite = screen.getByRole("menuitem", /^Favorite/u);
  const unfavorite = screen.getByRole("menuitem", /^Unfavorite/u);
  yield* Effect.promise(() =>
    expect(favorited ? unfavorite : favorite).toBeVisible()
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
      // Pressed before the first shows, the second would favorite it again.
      yield* expectFavoritedOnScreen({ browser, screen }, title, true);
      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* expectFavoritedOnScreen({ browser, screen }, title, false);
      yield* pageIdle(browser);
      expect(sent.length).toBe(1);

      sent[0]?.send();
      yield* Effect.promise(() =>
        expect.poll(() => sent.length, { timeout: 15_000 }).toBe(2)
      );
      sent[1]?.send();
      yield* Effect.promise(() =>
        expect.poll(favoritedOnServer, { timeout: 15_000 }).toBe(false)
      );

      // Live news comes in order: once a later card shows, the page has heard
      // of both writes.
      const later = `Saved later ${Date.now()}`;
      yield* library.create(later);
      yield* Effect.promise(() =>
        expect(cardNamed(screen, later)).toBeVisible()
      );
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
      const other = yield* library.create(`Settled ${run}`);
      yield* library.waitForProcessing([id, other]);

      // The browser's grid reads see the card as still processing until the
      // test says it's done.
      const card: { processing: boolean } = { processing: true };
      let reads = 0;
      let answered = 0;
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
              answered += 1;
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

      yield* Effect.promise(() => browser.clock.install());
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
      // It has heard once it hears of a later change.
      yield* library.waitForProcessing([id]);
      yield* Effect.promise(() =>
        library.client.cards.setArchived(other, true)
      );
      yield* Effect.promise(() =>
        expect(cardNamed(screen, `Settled ${run}`)).toHaveCount(0)
      );

      // The archive's own reads aren't the polling this looks for.
      const counts = () => [reads, answered];
      yield* readsEnd(browser, counts);
      card.processing = false;
      const settledFrom = reads;
      // The wait starts once the page has the last answer, which can be late.
      yield* until(
        "another read",
        Effect.promise(() => browser.clock.runFor(POLL_MS)).pipe(
          Effect.map(() => reads)
        ),
        (now) => now > settledFrom
      );
      yield* readsEnd(browser, counts);
      const quietFrom = reads;
      yield* Effect.promise(() => browser.clock.runFor(POLL_MS));
      yield* pageIdle(browser);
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
      const id = yield* library.create(`Told live before ${run}`);
      yield* library.waitForProcessing([id]);
      const { id: folderId } = yield* Effect.promise(() =>
        library.client.folders.create({ name: `Live ${run}` })
      );
      const reads: string[] = [];
      for (const path of ["me", "folders", "folders/*", "cards/changes?**"]) {
        yield* Effect.promise(() =>
          browser.route(`**/v1/${path}`, (route: WebRoute) => {
            reads.push(route.request.url);
            return route.continue();
          })
        );
      }
      const connections = yield* countConnections(browser);
      yield* gotoApp(browser, `/f/${folderId}`);
      yield* Effect.promise(() =>
        expect(screen.getByRole("link", `Live ${run}`)).toBeVisible({
          timeout: 30_000,
        })
      );
      // The page's own first reads end with its copy of the library, and with
      // everything read again once the live connection is up.
      yield* until("the live connection", connections, (count) => count > 0);
      yield* until(
        "the copy of the library",
        Effect.sync(() => reads.some((url) => url.includes("/cards/changes"))),
        (read) => read
      );
      yield* readsEnd(browser, () => [reads.length]);
      // A busy machine starts some of those after the page looks idle, and
      // reads everything again when its connection drops. So the change is made
      // again until one shows by itself; one that needs a read never does.
      let round = 0;
      yield* eventually(
        "a change that shows without a read",
        Effect.gen(function* () {
          round += 1;
          const after = `Told live after ${run}, round ${round}`;
          yield* Effect.promise(() =>
            library.client.folders.removeCards(folderId, [id])
          );
          yield* Effect.promise(() =>
            expect(screen.getByText("1 card")).toHaveCount(0)
          );
          yield* readsEnd(browser, () => [reads.length]);
          reads.length = 0;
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
          yield* readsEnd(browser, () => [reads.length]);
          expect(reads).toEqual([]);
        }),
        { timeout: "45 seconds" }
      );
    })
  ));

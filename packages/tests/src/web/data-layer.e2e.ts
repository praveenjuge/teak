import type { WebRoute } from "@e2e-dev/web";
import { gotoApp } from "../helpers/app";
import type { Browser, Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

// How the web app's data layer (apps/web/src/lib/appQueries.ts) behaves on
// the wire: an edit shows before the server answers and goes back if the
// write fails, writes reach the server in the order they were made, and a
// card still processing is read again until it settles.

const BULK = "**/v1/cards/bulk";
// The grid's pages, read with a query (`?limit=`), not meaning or relevance.
const SEARCH = "**/v1/cards/library?**";

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** A write the test holds: the handler waits until the test lets it go. */
interface HeldWrite {
  fail: () => void;
  send: () => void;
}

/** Holds every bulk card write until the test sends or fails it. */
const holdWrites = async (browser: Browser) => {
  const held: HeldWrite[] = [];
  await browser.route(BULK, async (route: WebRoute) => {
    const decided = await new Promise<"fail" | "send">((resolve) => {
      held.push({ fail: () => resolve("fail"), send: () => resolve("send") });
    });
    await (decided === "send"
      ? route.continue()
      : route.fulfill({
          status: 500,
          json: { code: "INTERNAL", error: "Something went wrong" },
        }));
  });
  return held;
};

const cardNamed = (screen: Screen, title: string) =>
  screen.getByRole("button", `Text: ${title}`, { exact: false });

/** Whether the card's menu offers Unfavorite, as a favorited card's does. */
const expectFavoritedOnScreen = async (
  { browser, screen }: { browser: Browser; screen: Screen },
  title: string,
  favorited: boolean
) => {
  await cardNamed(screen, title).secondaryTap();
  await expect(screen.getByRole("menu")).toBeVisible();
  const unfavorite = screen.getByRole("menuitem", "Unfavorite", {
    exact: false,
  });
  await (favorited
    ? expect(unfavorite).toBeVisible()
    : expect(unfavorite).toHaveCount(0));
  await browser.keyboard.press("Escape");
};

test("a favorite shows before the server answers, and goes back when the write fails", async ({
  browser,
  screen,
  library,
}) => {
  const title = `Optimistic favorite ${Date.now()}`;
  const id = await library.create(title);
  await library.waitForProcessing([id]);
  const favoritedOnServer = async () =>
    Boolean((await library.client.cards.get(id)).isFavorited);

  await gotoApp(browser, "/");
  const card = cardNamed(screen, title);
  await expect(card).toBeVisible({ timeout: 30_000 });

  // Each write waits here until the test lets it through.
  const held = await holdWrites(browser);

  await card.focus();
  await browser.keyboard.press("f");
  await expect.poll(() => held.length).toBe(1);
  await expectFavoritedOnScreen({ browser, screen }, title, true);
  expect(await favoritedOnServer()).toBe(false);
  held[0]?.send();
  await expect.poll(favoritedOnServer, { timeout: 15_000 }).toBe(true);

  // Unfavorite, and have the server refuse it: the card is a favorite again.
  await card.focus();
  await browser.keyboard.press("f");
  await expect.poll(() => held.length).toBe(2);
  await expectFavoritedOnScreen({ browser, screen }, title, false);
  held[1]?.fail();
  await expectFavoritedOnScreen({ browser, screen }, title, true);
  expect(await favoritedOnServer()).toBe(true);
});

test("writes reach the server one at a time, in the order they were made", async ({
  browser,
  screen,
  library,
}) => {
  const title = `Ordered writes ${Date.now()}`;
  const id = await library.create(title);
  await library.waitForProcessing([id]);
  const favoritedOnServer = async () =>
    Boolean((await library.client.cards.get(id)).isFavorited);

  await gotoApp(browser, "/");
  const card = cardNamed(screen, title);
  await expect(card).toBeVisible({ timeout: 30_000 });

  const sent = await holdWrites(browser);

  // Favorite, then unfavorite at once.
  await card.focus();
  await browser.keyboard.press("f");
  await expect.poll(() => sent.length).toBe(1);
  await browser.keyboard.press("f");
  await expectFavoritedOnScreen({ browser, screen }, title, false);
  // The unfavorite waits for the favorite to land.
  await sleep(1500);
  expect(sent.length).toBe(1);

  sent[0]?.send();
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(2);
  sent[1]?.send();
  await expect.poll(favoritedOnServer, { timeout: 15_000 }).toBe(false);

  // Once the reads after both writes are in, the screen still agrees.
  await sleep(3000);
  await expectFavoritedOnScreen({ browser, screen }, title, false);
  expect(await favoritedOnServer()).toBe(false);
});

/** The search answer with the card shown as still being processed. */
const markProcessing = (value: unknown, id: string): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => markProcessing(item, id));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const record = value as Record<string, unknown>;
  if (record.id === id) {
    return { ...record, processingStatus: { metadata: { status: "pending" } } };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, nested]) => [
      key,
      markProcessing(nested, id),
    ])
  );
};

test("a card still processing reads again until it settles, then stops", async ({
  browser,
  screen,
  library,
}) => {
  const run = Date.now();
  const before = `Processing before ${run}`;
  const after = `Processing after ${run}`;
  const id = await library.create(before);
  await library.waitForProcessing([id]);

  // The browser's grid reads see the card as still processing until the
  // test says it's done.
  const card: { processing: boolean } = { processing: true };
  let reads = 0;
  const answerAsProcessing = async (route: WebRoute) => {
    const { headers, method, postData, url } = route.request;
    const response = await fetch(url, { body: postData, headers, method });
    const answer: unknown = await response.json();
    await route.fulfill({
      status: response.status,
      json: (card.processing ? markProcessing(answer, id) : answer) as never,
    });
  };
  await browser.route(SEARCH, async (route) => {
    reads += 1;
    await answerAsProcessing(route);
  });
  // A live change patches the card's tile from its own read, so that read
  // sees it processing too.
  await browser.route(`**/v1/cards/${id}?**`, answerAsProcessing);

  await gotoApp(browser, "/");
  await expect(cardNamed(screen, before)).toBeVisible({ timeout: 30_000 });

  // What processing writes shows up without a reload.
  await library.client.cards.update(id, { content: after });
  await expect(cardNamed(screen, after)).toBeVisible({ timeout: 15_000 });

  // Once the card settles, the grid stops reading again. While live updates
  // are up it reads work in progress every 15 s (LIVE_POLL_MS), so wait
  // through two of those.
  card.processing = false;
  const settledFrom = reads;
  await expect
    .poll(() => reads, { timeout: 35_000 })
    .toBeGreaterThan(settledFrom);
  await sleep(2000);
  const quietFrom = reads;
  await sleep(8000);
  expect(reads - quietFrom).toBe(0);
});

test("the first page load comes with the library already in it", async ({
  browser,
  screen,
  library,
}) => {
  const title = `Server rendered ${Date.now()}`;
  const id = await library.create(title);
  await library.waitForProcessing([id]);

  await gotoApp(browser, "/");
  await expect(cardNamed(screen, title)).toBeVisible({ timeout: 30_000 });

  // The HTML the server sends for a fresh load already holds the card, with
  // no loading placeholder for the browser to swap out. The server waits only
  // briefly for its reads, so a busy machine can miss one load; it reloads.
  const serverRendered = () =>
    browser.evaluate(async (expected) => {
      const response = await fetch("/", { credentials: "same-origin" });
      const html = await response.text();
      return (
        html.includes(expected) && !html.includes('aria-label="Loading cards"')
      );
    }, title);
  await expect.poll(serverRendered, { timeout: 30_000 }).toBe(true);
});

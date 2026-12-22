import { appPath, gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const OLDER = "Urlstate kestrel older";
const NEWER = "Urlstate heron newer";
const TAG = "urlstate-tag";

const paramOf = async (url: Promise<string>, name: string) =>
  new URL(await url).searchParams.get(name);

test("the URL holds the library's search: deep links, chips, sort, Back and Forward", async ({
  browser,
  screen,
  library,
}) => {
  for (const [content, tags] of [
    [OLDER, [TAG]],
    [NEWER, []],
  ] as const) {
    await library.create(content, { tags: [...tags] });
  }
  await library.waitForProcessing(library.ids);

  const card = (content: string) =>
    screen.getByRole("button", `: ${content}`, { exact: false });
  const search = screen.getByRole("combobox");
  const order = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll("[data-card-id]")]
        .map((element) => element.textContent ?? "")
        .filter((text) => text.includes("Urlstate"))
        .map((text) => (text.includes("kestrel") ? "older" : "newer"))
        .join(",")
    );
  const historyLength = () => browser.evaluate(() => window.history.length);

  await gotoApp(browser, "/?q=urlstate%20kestrel");
  await expect(card(OLDER)).toBeVisible({ timeout: 30_000 });
  await expect(card(NEWER)).toBeHidden();
  await expect(screen.getByRole("button", "Remove kestrel")).toBeVisible();
  await expect(search).toHaveValue("");

  const entries = await historyLength();
  await screen.getByRole("button", "Remove kestrel").click();
  await expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate");
  await expect(card(NEWER)).toBeVisible({ timeout: 30_000 });
  expect(await historyLength()).toBe(entries);

  const pickSort = async (label: string) => {
    await screen.getByRole("button", "View", { exact: false }).click();
    await screen.getByRole("menuitemradio", label).click();
  };
  await pickSort("Newest first");
  await expect.poll(() => paramOf(browser.url(), "sort")).toBe("newest");
  await expect.poll(order).toBe("newer,older");
  await pickSort("Oldest first");
  await expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest");
  await expect.poll(order).toBe("older,newer");
  await browser.back();
  await expect.poll(() => paramOf(browser.url(), "sort")).toBe("newest");
  await expect.poll(order).toBe("newer,older");
  await expect(screen.getByRole("button", "Remove urlstate")).toBeVisible();
  await browser.forward();
  await expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest");
  await expect.poll(order).toBe("older,newer");

  const beforeTyping = await historyLength();
  await search.fill("heron");
  await expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate heron");
  await expect(card(OLDER)).toBeHidden();
  await expect(card(NEWER)).toBeVisible();
  expect(await historyLength()).toBe(beforeTyping);

  await reloadApp(browser);
  await expect(card(NEWER)).toBeVisible({ timeout: 30_000 });
  await expect(card(OLDER)).toBeHidden();
  await expect(screen.getByRole("button", "Remove heron")).toBeVisible();
  await expect(search).toHaveValue("");
  expect(await paramOf(browser.url(), "sort")).toBe("oldest");

  await gotoApp(browser, `/?tag=${TAG}`);
  await expect(card(OLDER)).toBeVisible({ timeout: 30_000 });
  await expect(card(NEWER)).toBeHidden();
  await expect(
    screen.getByRole("button", `Remove tag filter ${TAG}`)
  ).toBeVisible();
  await browser.back();
  await expect.poll(() => paramOf(browser.url(), "tag")).toBeNull();
  await expect(screen.getByRole("button", "Remove heron")).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    screen.getByRole("button", `Remove tag filter ${TAG}`)
  ).toBeHidden();
  await expect(card(NEWER)).toBeVisible();
  await expect(card(OLDER)).toBeHidden();

  await browser.forward();
  await expect(
    screen.getByRole("button", `Remove tag filter ${TAG}`)
  ).toBeVisible({ timeout: 30_000 });
  await screen.getByRole("button", `Remove tag filter ${TAG}`).click();
  await expect.poll(() => paramOf(browser.url(), "tag")).toBeNull();
  await expect(card(NEWER)).toBeVisible({ timeout: 30_000 });
  await browser.back();
  await expect.poll(() => paramOf(browser.url(), "tag")).toBe(TAG);
  await expect(card(NEWER)).toBeHidden();
});

// While a new search loads, the last answer stands in for it. When that
// answer was empty, the page waits for the new one instead of saying the
// new words found nothing.
test("a search after one that found nothing waits for its own answer", async ({
  browser,
  screen,
  library,
}) => {
  const content = "Urlstate plover waits";
  await library.create(content);
  await library.waitForProcessing(library.ids);

  const search = screen.getByRole("combobox");
  await gotoApp(browser, "/");
  await search.fill("zzqx-nothing");
  await expect(screen.getByText("Nothing found", { exact: false })).toBeVisible(
    { timeout: 30_000 }
  );

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await browser.route("**/v1/cards/library?**", async (route) => {
    const { headers, method, postData, url } = route.request;
    if (url.includes("plover")) {
      await held;
      await route.continue();
      return;
    }
    const response = await fetch(url, { body: postData, headers, method });
    const answer = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      status: response.status,
      json: {
        ...answer,
        items: [],
        pageInfo: { hasMore: false, nextCursor: null },
      } as never,
    });
  });
  // The search by meaning answering is when an empty stand-in would show.
  let meaningFor = "";
  await browser.route("**/v1/cards/library/meaning", async (route) => {
    const response = await fetch(route.request.url, {
      body: route.request.postData,
      headers: route.request.headers,
      method: route.request.method,
    });
    await route.fulfill({
      status: response.status,
      json: (await response.json()) as never,
    });
    meaningFor = route.request.postData ?? "";
  });

  await search.fill("urlstate plover");
  await expect.poll(() => meaningFor, { timeout: 30_000 }).toContain("plover");
  // While its answer is held, the grid shows the browser's own matches (or
  // loading, before that copy is ready), never the last search's empty state.
  await expect(
    screen.getByText("Nothing found for", { exact: false })
  ).toBeHidden();

  release();
  await expect(
    screen.getByRole("button", `: ${content}`, { exact: false })
  ).toBeVisible({ timeout: 30_000 });
});

test("removing a hidden search term keeps the other terms in the URL", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/?q=first%20second%20third%20fourth%20fifth");
  await screen.getByRole("button", "2 more filters").click();
  await screen.getByRole("menuitem", "Remove fourth").click();
  await expect
    .poll(() => paramOf(browser.url(), "q"))
    .toBe("first second third fifth");
  await screen.getByRole("button", "1 more filter").click();
  await expect(screen.getByRole("menuitem", "Remove fifth")).toBeVisible();
});

// The app writes these addresses itself, so a reload or a shared link has to
// open them: the server once redirected one with a comma to itself forever.
test("a search with commas or colons in its address opens", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/?type=link,image");
  await expect(
    screen.getByRole("button", "Remove type Link", { exact: false })
  ).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => paramOf(browser.url(), "type")).toBe("link,image");
  await reloadApp(browser);
  await expect(
    screen.getByRole("button", "Remove type Image", { exact: false })
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    screen.getByRole("button", "Remove type Link", { exact: false })
  ).toBeVisible();

  await gotoApp(browser, "/?q=red,%20oak%20is:favorite");
  await expect
    .poll(() => paramOf(browser.url(), "q"))
    .toBe("red, oak is:favorite");
});

// The box is on the page before the code that runs it.
test("words typed before the search box's code arrives still search", async ({
  browser,
  screen,
  library,
}) => {
  const content = "Urlstate avocet early";
  await library.create(content);
  await library.create("Urlstate dunlin early");
  await library.waitForProcessing(library.ids);

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = false;
  await browser.route(/\/assets\/LibraryScreen-[^/]+\.js$/, async (route) => {
    holding = true;
    await held;
    await route.continue();
  });
  // Not `gotoApp`: it waits for the code this test holds back.
  const loaded = browser.goto(appPath("/"));
  await expect.poll(() => holding).toBe(true);
  const search = screen.getByRole("combobox");
  await search.fill("avocet");
  expect(await paramOf(browser.url(), "q")).toBeNull();
  release();
  await loaded;
  await expect.poll(() => paramOf(browser.url(), "q")).toBe("avocet");
  await expect(search).toHaveValue("avocet");
  await expect(
    screen.getByRole("button", "Urlstate dunlin early", { exact: false })
  ).toBeHidden();
});

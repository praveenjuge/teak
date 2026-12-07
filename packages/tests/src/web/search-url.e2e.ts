import { api } from "@teak/shared/appApi";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const OLDER = "Urlstate kestrel older";
const NEWER = "Urlstate heron newer";
const TAG = "urlstate-tag";

const paramOf = async (url: Promise<string>, name: string) =>
  new URL(await url).searchParams.get(name);

// The library's search lives in the URL alone: a link opens it, every chip,
// filter and sort writes it, and Back and Forward show what it held.
test("the URL holds the library's search: deep links, chips, sort, Back and Forward", async ({
  browser,
  screen,
  library,
}) => {
  for (const [content, tags] of [
    [OLDER, [TAG]],
    [NEWER, []],
  ] as const) {
    library.ids.push(
      await library.client.mutation(api.cards.createCard, {
        content,
        type: "text",
        tags: [...tags],
      })
    );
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

  // A link with words opens them as chips, and only what they match.
  await gotoApp(browser, "/?q=urlstate%20kestrel");
  await expect(card(OLDER)).toBeVisible({ timeout: 30_000 });
  await expect(card(NEWER)).toBeHidden();
  await expect(screen.getByRole("button", "Remove kestrel")).toBeVisible();
  await expect(search).toHaveValue("");

  // Dropping a chip only replaces the entry.
  const entries = await historyLength();
  await screen.getByRole("button", "Remove kestrel").click();
  await expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate");
  await expect(card(NEWER)).toBeVisible({ timeout: 30_000 });
  expect(await historyLength()).toBe(entries);

  // A sort is a step: Back undoes it, Forward brings it back. Newest over a
  // search's Best match is named in the URL too.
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

  // Typed words reach the URL once typing pauses, in the same entry.
  const beforeTyping = await historyLength();
  await search.fill("heron");
  await expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate heron");
  await expect(card(OLDER)).toBeHidden();
  await expect(card(NEWER)).toBeVisible();
  expect(await historyLength()).toBe(beforeTyping);

  // A reload reads the whole search back: the words as chips, the sort.
  await reloadApp(browser);
  await expect(card(NEWER)).toBeVisible({ timeout: 30_000 });
  await expect(card(OLDER)).toBeHidden();
  await expect(screen.getByRole("button", "Remove heron")).toBeVisible();
  await expect(search).toHaveValue("");
  expect(await paramOf(browser.url(), "sort")).toBe("oldest");

  // A tag link is a filter chip of its own; Back returns to the search
  // before it, chips and all.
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

  // Removing the tag filter from the chip is a step too.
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
  library.ids.push(
    await library.client.mutation(api.cards.createCard, {
      content,
      type: "text",
    })
  );
  await library.waitForProcessing(library.ids);

  const search = screen.getByRole("combobox");
  await gotoApp(browser, "/");
  await search.fill("zzqx-nothing");
  await expect(screen.getByText("Nothing found", { exact: false })).toBeVisible(
    { timeout: 30_000 }
  );

  // From here every other read answers at once with no cards, so the stand-in
  // is always an empty answer, and the read for the new words waits until
  // the test lets it go.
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
  await expect(screen.getByRole("status", "Loading cards")).toBeVisible();
  await expect(
    screen.getByText("Nothing found for", { exact: false })
  ).toBeHidden();

  release();
  await expect(
    screen.getByRole("button", `: ${content}`, { exact: false })
  ).toBeVisible({ timeout: 30_000 });
});

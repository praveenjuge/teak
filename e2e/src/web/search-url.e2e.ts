import { Deferred, Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, gotoServerDrawn, reloadApp } from "../helpers/app";
import { pageIdle } from "../helpers/test";
import { expect, test } from "./fixtures";

const OLDER = "Urlstate kestrel older";
const NEWER = "Urlstate heron newer";
const TAG = "urlstate-tag";

const paramOf = (url: Promise<string>, name: string) =>
  runSpec(
    Effect.promise(() => url).pipe(
      Effect.map((value) => new URL(value).searchParams.get(name))
    )
  );

test("the URL holds the library's search: deep links, chips, sort, Back and Forward", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      for (const [content, tags] of [
        [OLDER, [TAG]],
        [NEWER, []],
      ] as const) {
        yield* library.create(content, { tags: [...tags] });
      }
      yield* library.waitForProcessing(library.ids);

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
      const historyLength = () =>
        Effect.promise(() => browser.evaluate(() => window.history.length));

      yield* gotoApp(browser, "/?q=urlstate%20kestrel");
      yield* Effect.promise(() =>
        expect(card(OLDER)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(NEWER)).toBeHidden());
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove kestrel")).toBeVisible()
      );
      yield* Effect.promise(() => expect(search).toHaveValue(""));

      const entries = yield* historyLength();
      yield* Effect.promise(() =>
        screen.getByRole("button", "Remove kestrel").click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate")
      );
      yield* Effect.promise(() =>
        expect(card(NEWER)).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* historyLength()).toBe(entries);

      const pickSort = Effect.fnUntraced(function* (label: string) {
        yield* Effect.promise(() =>
          screen.getByRole("button", "View", { exact: false }).click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitemradio", label).click()
        );
      });
      yield* pickSort("Newest first");
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("newest")
      );
      yield* Effect.promise(() => expect.poll(order).toBe("newer,older"));
      yield* pickSort("Oldest first");
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest")
      );
      yield* Effect.promise(() => expect.poll(order).toBe("older,newer"));
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("newest")
      );
      yield* Effect.promise(() => expect.poll(order).toBe("newer,older"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove urlstate")).toBeVisible()
      );
      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "sort")).toBe("oldest")
      );
      yield* Effect.promise(() => expect.poll(order).toBe("older,newer"));

      const beforeTyping = yield* historyLength();
      yield* Effect.promise(() => search.fill("heron"));
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "q")).toBe("urlstate heron")
      );
      yield* Effect.promise(() => expect(card(OLDER)).toBeHidden());
      yield* Effect.promise(() => expect(card(NEWER)).toBeVisible());
      expect(yield* historyLength()).toBe(beforeTyping);

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(card(NEWER)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(OLDER)).toBeHidden());
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove heron")).toBeVisible()
      );
      yield* Effect.promise(() => expect(search).toHaveValue(""));
      expect(yield* Effect.promise(() => paramOf(browser.url(), "sort"))).toBe(
        "oldest"
      );

      yield* gotoApp(browser, `/?tag=${TAG}`);
      yield* Effect.promise(() =>
        expect(card(OLDER)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(NEWER)).toBeHidden());
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Remove tag filter ${TAG}`)
        ).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "tag")).toBeNull()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove heron")).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Remove tag filter ${TAG}`)
        ).toBeHidden()
      );
      yield* Effect.promise(() => expect(card(NEWER)).toBeVisible());
      yield* Effect.promise(() => expect(card(OLDER)).toBeHidden());

      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `Remove tag filter ${TAG}`)
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", `Remove tag filter ${TAG}`).click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "tag")).toBeNull()
      );
      yield* Effect.promise(() =>
        expect(card(NEWER)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "tag")).toBe(TAG)
      );
      yield* Effect.promise(() => expect(card(NEWER)).toBeHidden());
    })
  ));

// While a new search loads, the last answer stands in for it. When that
// answer was empty, the page waits for the new one instead of saying the
// new words found nothing.
test("a search after one that found nothing waits for its own answer", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const content = "Urlstate plover waits";
      yield* library.create(content);
      yield* library.waitForProcessing(library.ids);

      const search = screen.getByRole("combobox");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => search.fill("zzqx-nothing"));
      yield* Effect.promise(() =>
        expect(screen.getByText("Nothing found", { exact: false })).toBeVisible(
          { timeout: 30_000 }
        )
      );

      const held = yield* Deferred.make<void>();
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/library?**", (route) =>
          runSpec(
            Effect.gen(function* () {
              const { headers, method, postData, url } = route.request;
              if (url.includes("plover")) {
                yield* Deferred.await(held);
                yield* Effect.promise(() => route.continue());
                return;
              }
              const response = yield* Effect.promise(() =>
                fetch(url, { body: postData, headers, method })
              );
              const answer = (yield* Effect.promise(() =>
                response.json()
              )) as Record<string, unknown>;
              yield* Effect.promise(() =>
                route.fulfill({
                  status: response.status,
                  json: {
                    ...answer,
                    items: [],
                    pageInfo: { hasMore: false, nextCursor: null },
                  } as never,
                })
              );
            })
          )
        )
      );
      // The search by meaning answering is when an empty stand-in would show.
      let meaningFor = "";
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/library/meaning", (route) =>
          runSpec(
            Effect.gen(function* () {
              const response = yield* Effect.promise(() =>
                fetch(route.request.url, {
                  body: route.request.postData,
                  headers: route.request.headers,
                  method: route.request.method,
                })
              );
              yield* Effect.promise(() => response.json()).pipe(
                Effect.flatMap((value) =>
                  Effect.promise(() =>
                    route.fulfill({
                      status: response.status,
                      json: value as never,
                    })
                  )
                )
              );
              meaningFor = route.request.postData ?? "";
            })
          )
        )
      );

      yield* Effect.promise(() => search.fill("urlstate plover"));
      yield* Effect.promise(() =>
        expect.poll(() => meaningFor, { timeout: 30_000 }).toContain("plover")
      );
      // While its answer is held, the grid shows the browser's own matches (or
      // loading, before that copy is ready), never the last search's empty state.
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Nothing found for", { exact: false })
        ).toBeHidden()
      );

      yield* Deferred.succeed(held, undefined);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", `: ${content}`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
    })
  ));

test("removing a hidden search term keeps the other terms in the URL", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/?q=first%20second%20third%20fourth%20fifth");
      yield* Effect.promise(() =>
        screen.getByRole("button", "2 more filters").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Remove fourth").click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() => paramOf(browser.url(), "q"))
          .toBe("first second third fifth")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "1 more filter").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("menuitem", "Remove fifth")).toBeVisible()
      );
    })
  ));

// The app writes these addresses itself, so a reload or a shared link has to
// open them: the server once redirected one with a comma to itself forever.
test("a search with commas or colons in its address opens", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/?type=link,image");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove type Link", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "type")).toBe("link,image")
      );
      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove type Image", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Remove type Link", { exact: false })
        ).toBeVisible()
      );

      yield* gotoApp(browser, "/?q=red,%20oak%20is:favorite");
      yield* Effect.promise(() =>
        expect
          .poll(() => paramOf(browser.url(), "q"))
          .toBe("red, oak is:favorite")
      );
    })
  ));

// The box is on the page before the code that runs it.
test("words typed before the search box's code arrives still search", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const content = "Urlstate avocet early";
      yield* library.create(content);
      yield* library.create("Urlstate dunlin early");
      yield* library.waitForProcessing(library.ids);

      const held = yield* Deferred.make<void>();
      let holding = false;
      yield* Effect.promise(() =>
        browser.route(/\/assets\/LibraryScreen-[^/]+\.js$/, (route) =>
          runSpec(
            Effect.gen(function* () {
              holding = true;
              yield* Deferred.await(held);
              yield* Effect.promise(() => route.continue());
            })
          )
        )
      );
      // Not `gotoApp`: it waits for the code this test holds back.
      const search = screen.getByRole("combobox");
      const { loaded } = yield* gotoServerDrawn(browser, "/", search);
      yield* Effect.promise(() => expect.poll(() => holding).toBe(true));
      yield* Effect.promise(() => search.fill("avocet"));
      expect(
        yield* Effect.promise(() => paramOf(browser.url(), "q"))
      ).toBeNull();
      yield* Deferred.succeed(held, undefined);
      yield* Effect.promise(() => loaded);
      yield* Effect.promise(() =>
        expect.poll(() => paramOf(browser.url(), "q")).toBe("avocet")
      );
      yield* Effect.promise(() => expect(search).toHaveValue("avocet"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "Urlstate dunlin early", { exact: false })
        ).toBeHidden()
      );
    })
  ));

test("suggestions that arrive after leaving the search box stay closed", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Urlstate late suggestion");
      yield* gotoApp(browser, "/");
      const search = screen.getByRole("combobox");
      // No card has the word, so nothing is suggested until one is tagged.
      const suggestion = screen.getByRole("option", "zebra", { exact: false });
      yield* Effect.promise(() => search.fill("zebra"));
      yield* Effect.promise(() => search.press("Tab"));
      const told = browser.waitForResponse(async (response) =>
        response.url.includes("/v1/tags/summary")
          ? (await response.text()).includes("zebra-tag")
          : false
      );
      yield* Effect.promise(() =>
        library.client.cards.update(id, { tags: ["zebra-tag"] })
      );
      yield* Effect.promise(() => told);
      yield* pageIdle(browser);
      yield* Effect.promise(() => expect(suggestion).toHaveCount(0));

      // It did arrive: back in the box, typing on shows it.
      yield* Effect.promise(() => search.fill("zebra-"));
      yield* Effect.promise(() => expect(suggestion).toBeVisible());
    })
  ));

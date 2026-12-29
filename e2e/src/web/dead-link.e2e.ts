import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { appHref, appPath, gotoApp } from "../helpers/app";
import { blockAndRecordRequests } from "../helpers/page-hooks";
import { seedScenario } from "../helpers/seed";
import { describe, retry } from "../helpers/test";
import { expect, test } from "./fixtures";

const startGoneSite = Effect.fnUntraced(function* () {
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    const status = Number(/^\/status\/(\d{3})/u.exec(request.url ?? "")?.[1]);
    response.writeHead(Number.isInteger(status) ? status : 200);
    response.end(request.method === "HEAD" ? undefined : "Not here");
  });
  yield* Effect.callback<void>((resume) => {
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
  });
  const { port } = server.address() as AddressInfo;
  return {
    // A public address, so the Worker's checks pass; the fake fetcher never
    // connects to it.
    origin: `http://1.1.1.1/teak-e2e-forward/${port}`,
    requests,
    stop: Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
  };
});

describe("Opening a link card", () => {
  test("shows Teak's archived copy, sandboxed with no scripts", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const site = yield* startGoneSite();
        yield* Effect.gen(function* () {
          yield* seedScenario(webAccount, "dead-links", {
            origin: site.origin,
          });
          const cards = (yield* Effect.promise(() =>
            library.client.cards.list({ limit: 100 })
          )).items;
          const goneUrl = `${site.origin}/status/404`;
          const gone = cards.find((card) => card.url === goneUrl);
          expect(gone).toBeDefined();
          const cardId = gone?.id ?? "";

          yield* retry(
            Effect.gen(function* () {
              yield* gotoApp(browser, `/open/${cardId}`);
              yield* Effect.promise(() =>
                expect(
                  screen.getByRole("heading", "Archived copy")
                ).toBeVisible({ timeout: 15_000 })
              );
              yield* Effect.promise(() =>
                expect(browser.locator("iframe")).toBeVisible({
                  timeout: 5000,
                })
              );
            }),
            { timeout: 60_000 }
          );

          expect(site.requests).toContain("HEAD /status/404");
          const sandbox = yield* Effect.promise(() =>
            browser.locator("iframe").getAttribute("sandbox")
          );
          expect(sandbox).toBe("allow-popups allow-popups-to-escape-sandbox");
          expect(sandbox).not.toContain("allow-scripts");
          expect(sandbox).not.toContain("allow-same-origin");
          yield* Effect.promise(() =>
            expect(browser.locator("iframe")).toHaveAttribute(
              "referrerpolicy",
              "no-referrer"
            )
          );
          yield* Effect.promise(() =>
            expect(
              screen.getByRole("link", "Try the original ↗")
            ).toHaveAttribute("href", goneUrl)
          );
          yield* Effect.promise(() =>
            expect(screen.getByRole("link", "Open in Teak")).toHaveAttribute(
              "href",
              appHref(`/?card=${cardId}`)
            )
          );

          yield* Effect.promise(() =>
            browser.setViewport({ width: 390, height: 844 })
          );
          const more = screen.getByRole("button", "More actions");
          yield* Effect.promise(() => more.click());
          yield* Effect.promise(() =>
            expect(
              screen.getByRole("menuitem", "Try the original ↗")
            ).toHaveAttribute("href", goneUrl)
          );
          yield* Effect.promise(() =>
            expect(
              screen.getByRole("menuitem", "Open in Teak")
            ).toHaveAttribute("href", appHref(`/?card=${cardId}`))
          );
          yield* Effect.promise(() => browser.keyboard.press("Escape"));
          yield* Effect.promise(() => expect(more).toBeFocused());
          yield* Effect.promise(() =>
            browser.setViewport({ width: 1440, height: 900 })
          );

          yield* gotoApp(browser, `/?card=${cardId}`);
          yield* Effect.promise(() =>
            expect(
              screen
                .getByRole("dialog")
                .getByText("Archived copy", { exact: true })
                .first()
            ).toBeVisible({ timeout: 15_000 })
          );
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* site.stop;
            })
          )
        );
      })
    ));

  test("a link marked gone shows it on its tile, and is:gone finds only it", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* seedScenario(webAccount, "dead-links", {});
        const { items } = yield* Effect.promise(() =>
          library.client.cards.search({ query: "is:gone" })
        );
        expect(items.map((card) => card.metadataTitle)).toEqual(["Gone: 410"]);
        expect(items[0]?.goneAt).toBeGreaterThan(0);

        yield* gotoApp(browser, "/?q=is%3Agone");
        const tiles = browser.locator("[data-card-shell]");
        yield* Effect.promise(() =>
          expect(tiles).toHaveCount(1, { timeout: 15_000 })
        );
        yield* Effect.promise(() =>
          expect(
            tiles.first().getByRole("img", "Gone from the web")
          ).toBeVisible()
        );

        yield* gotoApp(browser, `/?card=${items[0]?.id}`);
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("dialog")
              .getByText("Gone from the web", { exact: true })
              .first()
          ).toBeVisible({ timeout: 15_000 })
        );
      })
    ));

  test("Open link goes through /open only for a link with a copy, and an alive page goes on to the original", ({
    browser,
    library,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const site = yield* startGoneSite();
        yield* Effect.gen(function* () {
          yield* seedScenario(webAccount, "dead-links", {
            origin: site.origin,
          });
          const cards = (yield* Effect.promise(() =>
            library.client.cards.list({ limit: 100 })
          )).items;
          const idOf = (url: string) =>
            cards.find((card) => card.url === url)?.id ?? "";
          const aliveUrl = `${site.origin}/status/200`;
          const noCopyUrl = `${site.origin}/status/404?copy=none`;
          const alive = idOf(aliveUrl);
          expect(alive).toBeDefined();

          yield* gotoApp(browser, "/");
          yield* Effect.promise(() =>
            browser.evaluate(() => {
              const opened: string[][] = [];
              Object.assign(window, { __opened: opened });
              window.open = (...args: unknown[]) => {
                opened.push(args.map(String));
                return null;
              };
              return null;
            })
          );
          const openFrom = Effect.fnUntraced(function* (title: string) {
            const tile = browser.locator(
              `[data-card-shell]:has([aria-label="Link: ${title}"])`
            );
            yield* Effect.promise(() => tile.hover());
            yield* Effect.promise(() =>
              tile.getByRole("button", "Open link").click()
            );
          });
          yield* openFrom("Alive: 200 (opens the original)");
          yield* openFrom("Gone, with no copy (opens the original)");
          const opened = yield* Effect.promise(() =>
            browser.evaluate(
              () => (window as unknown as { __opened: string[][] }).__opened
            )
          );
          expect(opened).toEqual([
            [appPath(`/open/${alive}`), "_blank", "noopener"],
            [noCopyUrl, "_blank", "noopener,noreferrer"],
          ]);

          const left = yield* blockAndRecordRequests(
            browser,
            /\/teak-e2e-forward\/\d+\/status\/200$/u
          );
          yield* gotoApp(browser, `/open/${alive}`);
          yield* Effect.promise(() =>
            expect.poll(() => [...left]).toContain(aliveUrl)
          );
          expect(site.requests).toContain("HEAD /status/200");
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* site.stop;
            })
          )
        );
      })
    ));

  test("a slow check offers the original, then goes there by itself, as a failed one does at once", ({
    browser,
    library,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const url = "https://example.com/checked-slowly";
        const id = yield* library.create(url, { cardType: "link", url });
        const left = yield* blockAndRecordRequests(browser, /checked-slowly$/u);
        const check = yield* hold(
          browser,
          "POST",
          `/v1/cards/${id}/link-check`
        );
        // Stopped before the page opens: a clock that runs on reaches the
        // limit by itself on a slow machine.
        yield* Effect.promise(() => browser.clock.pauseAt(Date.now()));
        yield* gotoApp(browser, `/open/${id}`);
        yield* Effect.promise(() =>
          expect.poll(() => check.waiting.length).toBe(1)
        );
        yield* Effect.promise(() => browser.clock.runFor(200));
        yield* Effect.promise(() =>
          expect(screen.getByText("Opening example.com…")).toBeVisible()
        );
        const now = screen.getByRole("link", "Open the original now");
        yield* Effect.promise(() => expect(now).toBeHidden());
        yield* Effect.promise(() => browser.clock.runFor(1500));
        yield* Effect.promise(() => expect(now).toHaveAttribute("href", url));
        expect([...left]).toEqual([]);
        yield* Effect.promise(() => browser.clock.runFor(2500));
        yield* Effect.promise(() =>
          expect.poll(() => [...left]).toEqual([url])
        );
        check.send();
        // The blocked page's own error page would interrupt the next visit.
        yield* Effect.promise(() =>
          expect.poll(() => browser.url()).toContain("chrome-error:")
        );

        yield* Effect.promise(() => browser.clock.resume());
        yield* refuse(browser, "POST", `/v1/cards/${id}/link-check`, 400);
        yield* gotoApp(browser, `/open/${id}`);
        yield* Effect.promise(() =>
          expect.poll(() => [...left]).toEqual([url, url])
        );
      })
    ));

  test("says a card that isn't one isn't available", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/open/not-a-card");
        yield* Effect.promise(() =>
          expect(screen.getByText("This card isn’t available.")).toBeVisible({
            timeout: 15_000,
          })
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("link", "Back to Teak")).toHaveAttribute(
            "href",
            appHref("/")
          )
        );
      })
    ));
});

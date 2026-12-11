import path from "node:path";
import { Console, Effect, FileSystem, Schedule } from "effect";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { runScript } from "../../lib/runtime.ts";
import { currentStack } from "../../lib/stack-state.ts";
import {
  DOCS_FOLDER as FOLDER,
  DOCS_LINKS_NOTE as LINKS_NOTE,
  DOCS_TABLE_NOTE as TABLE_NOTE,
} from "../../seed/cards.ts";
import {
  failed,
  launchBrowser,
  promised,
  ROOT,
  type ScreenshotFailed,
  screenshotScript,
} from "../lib.ts";
import { CACHE, type CaptureMeta, captureFile, VIEWPORT } from "./common.ts";
import { SHOTS, type WebShot } from "./shots.ts";

/**
 * Captures the docs' web app shots from the local stack (`bun run dev --detach`)
 * into `.cache/`, signed in as the stack's seeded account. Run
 * `bun run seed showcase --apply --docs` first so the showcase cards lead
 * the library. Pass shot names to capture only those.
 */

const AUTH = path.join(CACHE, "auth.json");

interface Box {
  height: number;
  width: number;
  x: number;
  y: number;
}

interface Prepared {
  clip?: Box;
  markers?: Locator[];
}

const stack = currentStack(ROOT);
/** The local stack's web app, which every shot opens. */
const app = stack.state?.urls.appOrigin ?? "";

interface Account {
  email: string;
  password: string;
}

/** Docs show a made-up person, never the stack's account or its devices. */
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const replacements = (email: string): [RegExp, string][] => {
  const [user = "", domain = ""] = email.split("@");
  return [
    [new RegExp(escaped(email), "g"), "alex@example.com"],
    // Account settings set the address in two spans, so it can be truncated
    // before the @.
    [new RegExp(`^${escaped(user)}$`), "alex"],
    [new RegExp(`^@${escaped(domain)}$`), "@example.com"],
    // The local stack's dev account (scripts/dev/local-stack/devAccount.ts).
    [/^Teak Dev(eloper)?$/, "Alex Rivera"],
    [/^Chrome on Linux$/, "Chrome on macOS"],
    [/^Unknown device$/, "Safari on iPhone"],
    [/^verify-teak$/, "Reading list script"],
    [/^teakapi_secret_live_[0-9a-z]+_/, "teakapi_secret_live_3f8a91c2_"],
  ];
};

const scrubOnce = (page: Page, email: string) =>
  page.evaluate(
    (pairs) => {
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT
      );
      let seen = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const [source, flags, to] of pairs) {
          const pattern = new RegExp(source, flags);
          const text = node.textContent ?? "";
          if (pattern.test(text.trim())) {
            const value = text.trim();
            node.textContent = text.replace(value, value.replace(pattern, to));
            seen += 1;
          }
        }
      }
      return { seen, text: document.body.textContent ?? "" };
    },
    replacements(email).map(([pattern, to]) => [
      pattern.source,
      pattern.flags,
      to,
    ])
  );

/** One Playwright call; `capture` names the shot when it fails. */
const step = <A>(run: () => Promise<A>) => promised("in the browser", run);

/** Waits a fixed time for an animation or a debounce to finish. */
const pause = (page: Page, ms: number) => step(() => page.waitForTimeout(ms));

/** Waits for a locator to appear (or reach `state`). */
const appear = (
  locator: Locator,
  options?: Parameters<Locator["waitFor"]>[0]
) => step(() => locator.waitFor(options));

/**
 * Replaces the account's details until none are left on the page; the app
 * can render them again after the first pass (a refetch), so it checks.
 */
const scrub = (page: Page, email: string) =>
  step(() => scrubOnce(page, email)).pipe(
    Effect.flatMap(({ text }) =>
      text.includes(email) || /\bTeak Dev\b/.test(text)
        ? Effect.fail(
            failed("The account's email or name is still on the page.")
          )
        : Effect.void
    ),
    Effect.retry({ schedule: Schedule.spaced("300 millis"), times: 9 })
  );

const signIn = Effect.fnUntraced(function* (
  context: BrowserContext,
  account: Account
) {
  const page = yield* step(() => context.newPage());
  yield* step(() => page.goto(`${app}/`, { waitUntil: "domcontentloaded" }));
  const email = page.getByRole("textbox", { name: "Email" });
  yield* appear(email.or(page.getByRole("heading", { name: "Everything" })));
  if (yield* step(() => email.isVisible())) {
    yield* step(() => email.fill(account.email));
    yield* step(() =>
      page
        .getByRole("button", { name: /^Continue/ })
        .first()
        .click()
    );
    yield* step(() =>
      page.getByRole("textbox", { name: "Password" }).fill(account.password)
    );
    // Hosted WorkOS says "Sign in"; the local stack's emulator, "Continue".
    yield* step(() =>
      page.getByRole("button", { name: /^(Sign in|Continue)$/ }).click()
    );
    yield* appear(page.getByRole("heading", { name: "Everything" }), {
      timeout: 120_000,
    });
  }
  yield* step(() => context.storageState({ path: AUTH }));
  yield* step(() => page.close());
});

const settle = (page: Page) =>
  Effect.gen(function* () {
    yield* appear(page.getByRole("status", { name: "Loading cards" }), {
      state: "detached",
      timeout: 90_000,
    }).pipe(Effect.ignore);
    yield* step(() => page.waitForLoadState("networkidle")).pipe(Effect.ignore);
    yield* step(
      () =>
        // biome-ignore-start lint/plugin/no-promise-code: runs in the page, which has no Effect.
        page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            [...document.images]
              .filter(
                (image) => image.getBoundingClientRect().top < innerHeight
              )
              .map((image) => image.decode().catch(() => undefined))
          );
        })
      // biome-ignore-end lint/plugin/no-promise-code: runs in the page.
    );
    yield* pause(page, 600);
  });

const open = (page: Page, route: string, heading: string) =>
  Effect.gen(function* () {
    yield* step(() =>
      page.goto(`${app}${route}`, { waitUntil: "domcontentloaded" })
    );
    yield* appear(
      page.getByRole("heading", { name: heading, exact: true }).first()
    );
    yield* settle(page);
  });

const pad = (box: Box, by: number): Box => ({
  x: Math.max(0, box.x - by),
  y: Math.max(0, box.y - by),
  width: box.width + by * 2,
  height: box.height + by * 2,
});

const boxOf = (locator: Locator) =>
  step(() => locator.boundingBox()).pipe(
    Effect.flatMap((box) =>
      box
        ? Effect.succeed(box)
        : Effect.fail(failed(`Not on screen: ${locator}`))
    )
  );

const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

const SEARCH_QUERY = "architecture";

const settingsColumn = (page: Page, heading: string, last: Locator) =>
  Effect.gen(function* () {
    const top = yield* boxOf(
      page.getByRole("heading", { name: heading, exact: true, level: 2 })
    );
    const bottom = yield* boxOf(last);
    const x = top.x - 32;
    const y = top.y - 32;
    return {
      x,
      y,
      width: VIEWPORT.width - x,
      height: bottom.y + bottom.height + 32 - y,
    };
  });

const library = (page: Page) => open(page, "/", "Everything");

/** Types `query` into search and lets the results settle. */
const typeSearch = (page: Page, query: string, delay: number, wait: number) =>
  Effect.gen(function* () {
    yield* open(page, "/", "Everything");
    const box = page.getByRole("combobox", { name: "Search everything" });
    yield* step(() => box.click());
    yield* step(() => box.pressSequentially(query, { delay }));
    yield* pause(page, wait);
    yield* step(() => page.keyboard.press("Escape"));
  });

const search = (page: Page) =>
  typeSearch(page, SEARCH_QUERY, 40, 2500).pipe(Effect.andThen(settle(page)));

/** Clicks a card open and waits for its dialog. */
const openDialog = (page: Page, card: Locator) =>
  Effect.gen(function* () {
    yield* step(() => card.click());
    const dialog = page.getByRole("dialog").last();
    yield* appear(dialog);
    yield* settle(page);
    return dialog;
  });

const openCard = (page: Page) =>
  open(page, "/", "Everything").pipe(
    Effect.andThen(
      openDialog(
        page,
        page.getByRole("button", { name: "Image: Fallingwater.jpg" })
      )
    )
  );

const findAndOpen = (page: Page, query: string, card: RegExp) =>
  typeSearch(page, query, 30, 2000).pipe(
    Effect.andThen(
      openDialog(page, page.getByRole("button", { name: card }).first())
    )
  );

const fallingwater = (page: Page) =>
  findAndOpen(page, "Fallingwater", /^Link: Fallingwater/);

/** Opens the View menu and picks or waits for Revisit. */
const viewMenu = (page: Page, name: RegExp | string) =>
  step(() => page.getByRole("button", { name, exact: true }).first().click());

/** Gets a page ready for its shot; nothing returned means the full page. */
type Prepare = (
  page: Page
  // biome-ignore lint/suspicious/noConfusingVoidType: steps that only prepare the page succeed with void.
) => Effect.Effect<Prepared | void, ScreenshotFailed>;

const PREPARE: Record<string, Prepare> = {
  library,
  search,
  "card-detail": (page) =>
    Effect.gen(function* () {
      const dialog = yield* openCard(page);
      return {
        clip: yield* boxOf(dialog),
        markers: [
          dialog.getByText("Tags", { exact: true }),
          dialog.getByText("Summary", { exact: true }),
          dialog.getByText("Colors", { exact: true }),
        ],
      };
    }),
  "command-palette": (page) =>
    Effect.gen(function* () {
      yield* open(page, "/", "Everything");
      yield* step(() => page.keyboard.press("Control+k"));
      yield* appear(page.getByRole("dialog", { name: "Command palette" }));
      yield* pause(page, 400);
    }),
  "settings-account": (page) => open(page, "/settings", "Account"),
  import: (page) =>
    Effect.gen(function* () {
      yield* open(page, "/settings/data", "Import & export");
      yield* step(() => page.getByRole("combobox").first().click());
      yield* appear(page.getByRole("listbox"));
      yield* pause(page, 300);
    }),
  export: (page) => open(page, "/settings/data", "Import & export"),
  "connected-apps": (page) => open(page, "/settings/security", "Security"),
  "library-web": library,
  "search-web": (page) =>
    Effect.gen(function* () {
      yield* search(page);
      const main = yield* boxOf(page.locator("main"));
      return { clip: { x: main.x, y: 0, width: main.width, height: 600 } };
    }),
  "organize-web": (page) =>
    openCard(page).pipe(
      Effect.flatMap(boxOf),
      Effect.map((clip) => ({ clip }))
    ),
  "import-web": (page) =>
    Effect.gen(function* () {
      yield* open(page, "/settings/data", "Import & export");
      return {
        clip: yield* settingsColumn(
          page,
          "Import & export",
          page.getByText(/One export per week/)
        ),
      };
    }),
  "connected-apps-web": (page) =>
    Effect.gen(function* () {
      yield* open(page, "/settings/security", "Security");
      return {
        clip: yield* settingsColumn(
          page,
          "Security",
          page.getByRole("region", { name: "Connected apps" })
        ),
      };
    }),
  "card-types": (page) =>
    Effect.gen(function* () {
      yield* library(page);
      const main = yield* boxOf(page.locator("main"));
      return {
        clip: {
          x: main.x,
          y: 64,
          width: main.width,
          height: VIEWPORT.height - 64,
        },
      };
    }),
  reader: (page) =>
    Effect.gen(function* () {
      const dialog = yield* fallingwater(page);
      yield* appear(dialog.getByRole("radio", { name: "Read" }));
      yield* step(() =>
        dialog
          .locator("article p")
          .filter({ hasText: "is a house museum" })
          .first()
          .evaluate((paragraph) => {
            paragraph.scrollIntoView({ block: "start" });
            let scroller = paragraph.parentElement;
            while (scroller && scroller.scrollHeight <= scroller.clientHeight) {
              scroller = scroller.parentElement;
            }
            scroller?.scrollBy(0, -96);
          })
      );
      yield* settle(page);
      return { clip: yield* boxOf(dialog) };
    }),
  highlights: (page) =>
    Effect.gen(function* () {
      const dialog = yield* fallingwater(page);
      // Highlights are painted with the CSS Custom Highlight API, so find the
      // paragraph that holds the seeded quote instead of an element.
      const highlight = dialog
        .locator("article p")
        .filter({ hasText: "cantilevered, extending outward" })
        .first();
      yield* appear(highlight);
      yield* step(() =>
        highlight.evaluate((mark) => mark.scrollIntoView({ block: "center" }))
      );
      yield* settle(page);
      return {
        clip: yield* boxOf(dialog),
        markers: [highlight, dialog.getByText(/^Highlights/).first()],
      };
    }),
  "view-menu": (page) =>
    Effect.gen(function* () {
      yield* library(page);
      yield* viewMenu(page, "View");
      yield* appear(page.getByRole("menuitemradio", { name: "Revisit" }));
      yield* pause(page, 300);
    }),
  "pinned-cards": (page) =>
    Effect.gen(function* () {
      yield* library(page);
      const strip = page.locator("[data-pinned-strip] [data-card-id]");
      // Strip cards come first in the page, so the first grid card is the one
      // after them.
      let pinned = yield* step(() => strip.count());
      while (pinned < 3) {
        const next = pinned;
        yield* step(() => page.locator("[data-card-id]").nth(next).focus());
        yield* step(() => page.keyboard.press("p"));
        yield* appear(strip.nth(next));
        pinned = yield* step(() => strip.count());
      }
      yield* step(() =>
        page.evaluate(() =>
          (document.activeElement as HTMLElement | null)?.blur()
        )
      );
      yield* step(() => page.mouse.move(0, 0));
      yield* settle(page);
    }),
  folder: (page) =>
    Effect.gen(function* () {
      yield* library(page);
      yield* step(() =>
        page.getByRole("link", { name: new RegExp(`^${FOLDER}`) }).click()
      );
      yield* appear(page.getByRole("heading", { name: FOLDER }).first());
      yield* settle(page);
    }),
  tags: (page) => open(page, "/tags", "Tags"),
  revisit: (page) =>
    Effect.gen(function* () {
      yield* library(page);
      yield* viewMenu(page, "View");
      yield* step(() =>
        page.getByRole("menuitemradio", { name: "Revisit" }).click()
      );
      const keep = page.getByRole("button", { name: /^Keep/ }).first();
      yield* appear(keep);
      for (let tries = 0; tries < 15; tries += 1) {
        yield* settle(page);
        const images = yield* step(() =>
          page.getByRole("dialog").last().locator("img").count()
        );
        if (images) {
          break;
        }
        yield* step(() => keep.click());
      }
    }),
  "note-links": (page) =>
    findAndOpen(page, LINKS_NOTE, new RegExp(`^Text: ${LINKS_NOTE}`)).pipe(
      Effect.flatMap(boxOf),
      Effect.map((clip) => ({ clip }))
    ),
  "note-table": (page) =>
    Effect.gen(function* () {
      const dialog = yield* findAndOpen(
        page,
        TABLE_NOTE,
        new RegExp(`^Text: ${TABLE_NOTE}`)
      );
      yield* appear(dialog.locator("table").first());
      return { clip: yield* boxOf(dialog) };
    }),
  "link-details": (page) =>
    Effect.gen(function* () {
      const dialog = yield* fallingwater(page);
      yield* step(() => dialog.getByRole("radio", { name: "Preview" }).click());
      yield* step(() =>
        dialog.getByRole("button", { name: "More details" }).click()
      );
      yield* settle(page);
      return {
        clip: yield* boxOf(dialog),
        markers: [
          dialog.getByText("About", { exact: true }),
          dialog.getByText("Archived copy", { exact: true }),
        ],
      };
    }),
  "api-keys": (page) => open(page, "/settings/integrations", "Integrations"),
  language: (page) =>
    Effect.gen(function* () {
      yield* open(page, "/settings/appearance", "Appearance");
      const heading = page.getByText("Language", { exact: true });
      yield* step(() => page.getByRole("combobox").last().click());
      const list = page.getByRole("listbox");
      yield* appear(list);
      yield* pause(page, 300);
      const top = yield* boxOf(heading);
      return { clip: pad(union(top, yield* boxOf(list)), 40) };
    }),
  "why-we-built-teak": (page) => open(page, "/?type=image", "Everything"),
  "rediscovering-what-you-saved": (page) =>
    Effect.gen(function* () {
      yield* open(page, "/?type=image", "Everything");
      yield* viewMenu(page, /^View\b/);
      yield* step(() =>
        page.getByRole("menuitemradio", { name: "Revisit" }).click()
      );
      yield* appear(page.getByRole("button", { name: /^Keep/ }).first());
      yield* appear(page.getByText("Image", { exact: true }).first());
      yield* settle(page);
    }),
  "search-by-meaning": (page) =>
    open(page, "/?q=japanese%20prints", "Everything"),
  "build-a-moodboard-in-teak": (page) =>
    Effect.gen(function* () {
      yield* library(page);
      yield* step(() => page.getByRole("link", { name: /^Moodboard/ }).click());
      yield* appear(page.getByRole("heading", { name: "Moodboard" }).first());
      yield* settle(page);
    }),
  "small-features-in-teak": (page) =>
    Effect.gen(function* () {
      yield* library(page);
      yield* step(() => page.keyboard.press("Shift+Slash"));
      yield* appear(page.getByRole("dialog").last());
      yield* pause(page, 400);
    }),
};

/** Where each marker sits, relative to the clip. */
const markerSpots = (prepared: Prepared) =>
  Effect.forEach(prepared.markers ?? [], (marker, index) =>
    Effect.map(boxOf(marker), (box) => ({
      n: index + 1,
      x: box.x - (prepared.clip?.x ?? 0),
      y: box.y + box.height / 2 - (prepared.clip?.y ?? 0),
    }))
  );

const capture = Effect.fnUntraced(function* (
  context: BrowserContext,
  shot: WebShot,
  email: string
) {
  const fs = yield* FileSystem.FileSystem;
  const prepare = PREPARE[shot.name];
  if (!prepare) {
    return yield* failed(`No capture steps for ${shot.name}`);
  }
  const meta = yield* Effect.acquireUseRelease(
    step(() => context.newPage()),
    (page) =>
      Effect.gen(function* () {
        const prepared = (yield* prepare(page)) ?? {};
        yield* scrub(page, email);
        const found: CaptureMeta = {};
        if (prepared.markers?.length) {
          found.markers = yield* markerSpots(prepared);
        }
        yield* step(() =>
          page.screenshot({
            path: captureFile(shot.name),
            clip: prepared.clip,
            animations: "disabled",
          })
        );
        return found;
      }),
    (page) => step(() => page.close()).pipe(Effect.ignore)
  ).pipe(
    Effect.mapError((error) =>
      failed(`capturing ${shot.name}: ${error.message}`)
    )
  );
  yield* fs.writeFileString(
    path.join(CACHE, `${shot.name}.json`),
    JSON.stringify(meta, null, 2)
  );
  yield* Console.log(`captured ${shot.name}`);
});

const captureAll = Effect.fn("captureDocsShots")(function* (wanted: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const account = stack.state?.account;
  if (!(account && stack.phase === "ready")) {
    return yield* failed(
      "Start this checkout's dev stack first: bun run dev --detach (its seeded account signs in)."
    );
  }
  const shots = SHOTS.filter(
    (shot): shot is WebShot =>
      shot.kind === "web" && (!wanted.length || wanted.includes(shot.name))
  );
  yield* fs.makeDirectory(CACHE, { recursive: true });
  const signedIn = yield* fs.exists(AUTH);
  const browser = yield* launchBrowser();
  const context = yield* promised("opening the browser", () =>
    browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      colorScheme: "light",
      locale: "en-US",
      timezoneId: "America/Los_Angeles",
      storageState: signedIn ? AUTH : undefined,
    })
  );
  yield* promised("hiding scrollbars", () =>
    context.addInitScript(() => {
      const style = document.createElement("style");
      style.textContent = "*{scrollbar-width:none!important}";
      document.addEventListener("DOMContentLoaded", () =>
        document.head.append(style)
      );
    })
  );
  yield* signIn(context, account).pipe(
    Effect.mapError((error) => failed(`signing in: ${error.message}`))
  );
  for (const shot of shots) {
    yield* capture(context, shot, account.email);
  }
}, Effect.scoped);

if (import.meta.main) {
  runScript(screenshotScript(captureAll(process.argv.slice(2))));
}

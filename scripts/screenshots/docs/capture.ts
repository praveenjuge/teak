import path from "node:path";
import { FILES_SITE_ICON_PATH } from "@teak/shared/files/siteIcons";
import { Console, Effect, FileSystem, Schedule } from "effect";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { runScript } from "../../lib/runtime.ts";
import { currentStack } from "../../lib/stack-state.ts";
import {
  DOCS_ARTICLE,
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
const app = `${stack.state?.urls.appOrigin ?? ""}/app`;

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
    [new RegExp(`^${escaped(user)}$`), "alex"],
    [new RegExp(`^@${escaped(domain)}$`), "@example.com"],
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
      // The page's own data is in its scripts, which no picture shows.
      let shown = "";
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
        if (node.parentElement?.tagName !== "SCRIPT") {
          shown += node.textContent;
        }
      }
      return { seen, text: shown };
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

const appear = (
  locator: Locator,
  options?: Parameters<Locator["waitFor"]>[0]
) => step(() => locator.waitFor(options));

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

/**
 * The devices, apps and imports Settings lists. The local stack has no
 * connected apps, and its devices and imports are left from earlier runs.
 */
const showSampleSettings = Effect.fnUntraced(function* (
  context: BrowserContext
) {
  const lastUsedAt = Date.now();
  const connectedAt = lastUsedAt - 30 * 86_400_000;
  const pageInfo = { hasMore: false, nextCursor: null };
  yield* step(() =>
    context.route(/\/v1\/imports\/latest(\?|$)/, (route) =>
      route.fulfill({ json: { import: null } })
    )
  );
  yield* step(() =>
    context.route(/\/v1\/connections(\?|$)/, (route) =>
      route.fulfill({
        json: {
          items: ["Chrome extension", "Raycast", "Teak CLI"].map((name) => ({
            clientId: name,
            connectedAt,
            consentId: name,
            lastUsedAt,
            name,
          })),
          pageInfo,
        },
      })
    )
  );
  yield* step(
    () =>
      /* eslint-disable teak/no-promise-code -- Playwright's own handler. */
      context.route(/\/v1\/sessions(\?|$)/, async (route) => {
        const response = await route.fetch();
        const { items } = await response.json();
        const [first] = items;
        const device = (browser: string, os: string, current: boolean) => ({
          ...first,
          agent: { browser, kind: "browser", os },
          current,
          id: `${browser}-${os}`,
          lastActiveAt: lastUsedAt,
        });
        await route.fulfill({
          json: {
            items: [
              device("chrome", "macos", true),
              device("safari", "ios", false),
            ],
            pageInfo,
          },
        });
      })
    /* eslint-enable teak/no-promise-code */
  );
});

/**
 * What Teak writes about the cards that are shown open. On a stack without
 * Workers AI these are fakes, which say nothing about the card.
 */
const SAMPLE_TEXT: Record<string, { aiSummary: string; aiTags: string[] }> = {
  "Fallingwater.jpg": {
    aiSummary:
      "A modern house built into a rocky hillside, with a waterfall running directly beneath it and forest on every side.",
    aiTags: ["waterfall", "forest", "modernism"],
  },
  [DOCS_ARTICLE]: {
    aiSummary:
      "How Frank Lloyd Wright designed Fallingwater over a waterfall in Pennsylvania, how it was built, and how it became a museum.",
    aiTags: ["frank lloyd wright", "house museum"],
  },
  [LINKS_NOTE]: {
    aiSummary:
      "A direction for the Halden lobby that takes stone, water and warm timber from Fallingwater and keeps the light low.",
    aiTags: ["lobby", "interior", "timber"],
  },
  [TABLE_NOTE]: {
    aiSummary:
      "A type scale for the Halden rebrand, from display to caption, with sizes, line heights and tracking.",
    aiTags: ["type scale", "rebrand"],
  },
};

const sampleTextOf = (card: Record<string, unknown>) =>
  [card.fileName, card.url, card.title]
    .map((name) => SAMPLE_TEXT[String(name)])
    .find(Boolean);

const withSampleText = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(withSampleText);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const entries = Object.entries(value).map(([key, inner]) => [
    key,
    withSampleText(inner),
  ]);
  return {
    ...Object.fromEntries(entries),
    ...("aiTags" in value ? sampleTextOf(value) : undefined),
  };
};

const showSampleText = (context: BrowserContext) =>
  step(
    () =>
      /* eslint-disable teak/no-promise-code -- Playwright's own handler. */
      context.route(/\/v1\/(cards|search|me)\b/, async (route) => {
        if (route.request().method() !== "GET") {
          return route.continue();
        }
        // A page closing with a request on its way ends it here.
        const response = await route.fetch().catch(() => undefined);
        if (!response) {
          return route.abort().catch(() => undefined);
        }
        const json = await response.json().catch(() => undefined);
        await route
          .fulfill(
            json ? { json: withSampleText(json), response } : { response }
          )
          .catch(() => undefined);
      })
    /* eslint-enable teak/no-promise-code */
  );

/**
 * What a search by meaning adds to the cards that hold the words, by query,
 * and the tags of the samples. Both need Workers AI, which a cloud session's
 * stack fakes.
 */
const SAMPLE_RELATED: Record<string, string[]> = {
  architecture: [
    "Diamond pattern facade.jpg",
    "Curved oak ceiling.jpg",
    "Concrete skylights.jpg",
    "White concrete curves.jpg",
    "Axel Towers, Copenhagen.jpg",
    "Looking up, concrete.jpg",
    "Fallingwater.jpg",
    "Eames lounge by the fire.jpg",
    LINKS_NOTE,
    "Desert modernism",
  ],
  "japanese prints": [
    "Under the Wave off Kanagawa.jpg",
    "Mishima, Morning Mist.jpg",
  ],
};

const SAMPLE_TAGS: [name: string, count: number][] = [
  ["design", 27],
  ["architecture", 11],
  ["minimalism", 10],
  ["palette", 9],
  ["colors", 8],
  ["getting-started", 8],
  ["color", 6],
  ["halden", 6],
  ["typography", 6],
  ["ui", 6],
  ["inspiration", 5],
  ["interior", 5],
  ["modern", 5],
  ["abstract", 4],
  ["art", 4],
  ["interface", 4],
  ["nature", 4],
  ["reading", 4],
  ["branding", 3],
  ["building", 3],
  ["creativity", 3],
  ["ideas", 3],
  ["poster", 3],
  ["print", 3],
  ["furniture", 2],
  ["japan", 2],
  ["moodboard", 2],
  ["pattern", 2],
  ["quotes", 2],
  ["warm", 2],
];

const showSampleSearches = Effect.fnUntraced(function* (
  context: BrowserContext
) {
  yield* step(() =>
    context.route(/\/v1\/tags\/summary(\?|$)/, (route) =>
      route.fulfill({
        json: {
          summary: {
            items: SAMPLE_TAGS.map(([name, count]) => ({ count, name })),
          },
        },
      })
    )
  );
  yield* step(
    () =>
      /* eslint-disable teak/no-promise-code -- Playwright's own handler. */
      context.route(/\/v1\/cards\/library\?/, async (route) => {
        const url = new URL(route.request().url());
        const related = SAMPLE_RELATED[url.searchParams.get("q") ?? ""];
        if (!related) {
          return route.fallback();
        }
        const answer = await route.fetch().catch(() => undefined);
        url.searchParams.delete("q");
        url.searchParams.delete("sort");
        url.searchParams.set("limit", "100");
        const all = await route.fetch({ url: url.href }).catch(() => undefined);
        if (!(answer && all)) {
          return route.abort().catch(() => undefined);
        }
        const found = await answer.json();
        const { items } = await all.json();
        const shown = new Set(found.items.map(({ id }: { id: string }) => id));
        const more = related.flatMap((title) =>
          items
            .filter(
              (card: { id: string; title: string }) =>
                card.title === title && !shown.has(card.id)
            )
            .map((card: object) => ({ ...card, matchedByMeaning: true }))
        );
        await route
          .fulfill({
            json: { ...found, items: [...found.items, ...more] },
            response: answer,
          })
          .catch(() => undefined);
      })
    /* eslint-enable teak/no-promise-code */
  );
});

/**
 * Site icons, fetched here: the stack can't in a cloud session, where every
 * link would show the plain globe.
 */
const showSiteIcons = (context: BrowserContext) =>
  step(
    () =>
      /* eslint-disable teak/no-promise-code -- Playwright's own handler. */
      context.route(`**${FILES_SITE_ICON_PATH}/*`, async (route) => {
        const host = path.basename(new URL(route.request().url()).pathname);
        const icon = await fetch(
          `https://www.google.com/s2/favicons?domain=${host}&sz=64`
        ).catch(() => undefined);
        return icon?.ok
          ? route.fulfill({
              body: Buffer.from(await icon.arrayBuffer()),
              contentType: icon.headers.get("content-type") ?? "image/png",
            })
          : route.abort();
      })
    /* eslint-enable teak/no-promise-code */
  );

const settle = (page: Page) =>
  Effect.gen(function* () {
    yield* appear(page.getByRole("status", { name: "Loading cards" }), {
      state: "detached",
      timeout: 90_000,
    }).pipe(Effect.ignore);
    yield* step(() => page.waitForLoadState("networkidle")).pipe(Effect.ignore);
    yield* step(
      () =>
        /* eslint-disable teak/no-promise-code -- runs in the page, which has no Effect. */
        page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            [...document.images]
              .filter((image) => {
                // One that doesn't show may never load.
                const { top, width } = image.getBoundingClientRect();
                return width > 0 && top < innerHeight;
              })
              .map((image) => image.decode().catch(() => undefined))
          );
        })
      /* eslint-enable teak/no-promise-code */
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

/** `below` is the space kept under `last`: less than the gap to what follows. */
const settingsColumn = (
  page: Page,
  heading: string,
  last: Locator,
  below = 32
) =>
  Effect.gen(function* () {
    const top = yield* boxOf(
      page.getByRole("heading", { name: heading, exact: true, level: 2 })
    );
    const bottom = yield* boxOf(last);
    const card = yield* boxOf(
      page.locator('[data-slot="settings-group"]').first()
    );
    const x = card.x - 32;
    const y = top.y - 32;
    return {
      x,
      y,
      width: card.width + 64,
      height: bottom.y + bottom.height + below - y,
    };
  });

const library = (page: Page) => open(page, "/", "Everything");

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

const CARD_ID = "data-card-id";

/** Finds a card by searching, then opens it beside the whole library. */
const findAndOpen = (page: Page, query: string, card: RegExp) =>
  Effect.gen(function* () {
    yield* typeSearch(page, query, 30, 2000);
    const tile = page.getByRole("button", { name: card }).first();
    yield* appear(tile);
    const id = yield* step(() => tile.getAttribute(CARD_ID));
    yield* open(page, `/?card=${id}`, "Everything");
    const panel = page.getByRole("dialog").last();
    yield* appear(panel);
    yield* step(() => page.mouse.move(0, 0));
    yield* settle(page);
    return panel;
  });

/** Scrolls the open card until `last` is just above the panel's end. */
const scrollCardTo = (page: Page, last: Locator) =>
  Effect.gen(function* () {
    yield* step(() =>
      last.evaluate((node) => {
        const scroller = node.closest("[data-card-scroller]");
        const below =
          node.getBoundingClientRect().bottom -
          (scroller?.getBoundingClientRect().bottom ?? 0);
        scroller?.scrollBy({ behavior: "instant", top: below + 24 });
      })
    );
    yield* settle(page);
  });

/** An image card, down to its colors. */
const openCard = (page: Page) =>
  Effect.gen(function* () {
    const panel = yield* findAndOpen(
      page,
      "Fallingwater",
      /^Image: Fallingwater\.jpg/
    );
    yield* scrollCardTo(page, panel.getByText("Colors", { exact: true }));
    return panel;
  });

const fallingwater = (page: Page) =>
  findAndOpen(page, "Fallingwater", /^Link: Fallingwater/);

const viewMenu = (page: Page, name: RegExp | string) =>
  step(() => page.getByRole("button", { name, exact: true }).first().click());

type Prepare = (page: Page) => Effect.Effect<Prepared | void, ScreenshotFailed>;

const PREPARE: Record<string, Prepare> = {
  library,
  search,
  "card-detail": (page) =>
    Effect.gen(function* () {
      const dialog = yield* openCard(page);
      return {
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
      yield* step(() =>
        page.getByRole("button", { name: "Start import" }).click()
      );
      const dialog = page.getByRole("dialog", { name: "Import cards" });
      yield* step(() => dialog.getByRole("combobox").click());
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
    Effect.gen(function* () {
      yield* openCard(page);
      const { x } = yield* boxOf(page.getByRole("main"));
      return {
        clip: { x, y: 0, width: VIEWPORT.width - x, height: VIEWPORT.height },
      };
    }),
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
          page.getByRole("region", { name: "Connected apps" }),
          20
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
      const intro = dialog
        .locator("article p")
        .filter({ hasText: "is a house museum" })
        .first();
      yield* appear(intro);
      yield* step(() =>
        intro.evaluate((text) => {
          // Just under the Preview and Read switch.
          text.style.scrollMarginTop = "4.5rem";
          text.scrollIntoView({ block: "start" });
        })
      );
      yield* settle(page);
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
        const deck = page.getByRole("dialog").last();
        const images = yield* step(() => deck.locator("img").count());
        const starter = yield* step(() => deck.getByText(/Teak/).count());
        if (images && !starter) {
          break;
        }
        yield* step(() => keep.click());
      }
    }),
  "note-links": (page) =>
    findAndOpen(page, LINKS_NOTE, new RegExp(`^Text: ${LINKS_NOTE}`)).pipe(
      Effect.asVoid
    ),
  "note-table": (page) =>
    Effect.gen(function* () {
      const dialog = yield* findAndOpen(
        page,
        TABLE_NOTE,
        new RegExp(`^Text: ${TABLE_NOTE}`)
      );
      yield* appear(dialog.locator("table").first());
    }),
  "link-details": (page) =>
    Effect.gen(function* () {
      const dialog = yield* fallingwater(page);
      yield* step(() =>
        dialog.getByRole("button", { name: "Preview", exact: true }).click()
      );
      yield* settle(page);
      return {
        markers: [
          dialog.getByText("About", { exact: true }),
          dialog.getByText("Updated", { exact: true }),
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
  // It pins cards, which every later shot of the library would show.
  const PINS = "pinned-cards";
  const shots = SHOTS.filter(
    (shot): shot is WebShot =>
      shot.kind === "web" && (!wanted.length || wanted.includes(shot.name))
  ).sort((a, b) => Number(a.name === PINS) - Number(b.name === PINS));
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
  yield* showSampleSettings(context);
  yield* showSampleText(context);
  yield* showSampleSearches(context);
  yield* showSiteIcons(context);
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

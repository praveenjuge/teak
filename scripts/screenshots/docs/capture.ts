import path from "node:path";
import { Console, Effect, FileSystem } from "effect";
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

/**
 * Replaces the account's details until none are left on the page; the app
 * can render them again after the first pass (a refetch), so it checks.
 */
const scrub = async (page: Page, email: string) => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const { text } = await scrubOnce(page, email);
    if (!(text.includes(email) || /\bTeak Dev\b/.test(text))) {
      return;
    }
    await page.waitForTimeout(300);
  }
  throw new Error("The account's email or name is still on the page.");
};

const signIn = async (context: BrowserContext, account: Account) => {
  const page = await context.newPage();
  await page.goto(`${app}/`, { waitUntil: "domcontentloaded" });
  const email = page.getByRole("textbox", { name: "Email" });
  await email.or(page.getByRole("heading", { name: "Everything" })).waitFor();
  if (await email.isVisible()) {
    await email.fill(account.email);
    await page
      .getByRole("button", { name: /^Continue/ })
      .first()
      .click();
    await page
      .getByRole("textbox", { name: "Password" })
      .fill(account.password);
    // Hosted WorkOS says "Sign in"; the local stack's emulator, "Continue".
    await page.getByRole("button", { name: /^(Sign in|Continue)$/ }).click();
    await page
      .getByRole("heading", { name: "Everything" })
      .waitFor({ timeout: 120_000 });
  }
  await context.storageState({ path: AUTH });
  await page.close();
};

const settle = async (page: Page) => {
  await page
    .getByRole("status", { name: "Loading cards" })
    .waitFor({ state: "detached", timeout: 90_000 })
    .catch(() => undefined);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((image) => image.getBoundingClientRect().top < innerHeight)
        .map((image) => image.decode().catch(() => undefined))
    );
  });
  await page.waitForTimeout(600);
};

const open = async (
  page: Page,
  route: string,
  heading: string
): Promise<undefined> => {
  await page.goto(`${app}${route}`, { waitUntil: "domcontentloaded" });
  await page
    .getByRole("heading", { name: heading, exact: true })
    .first()
    .waitFor();
  await settle(page);
};

const pad = (box: Box, by: number): Box => ({
  x: Math.max(0, box.x - by),
  y: Math.max(0, box.y - by),
  width: box.width + by * 2,
  height: box.height + by * 2,
});

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`Not on screen: ${locator}`);
  }
  return box;
};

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

const settingsColumn = async (page: Page, heading: string, last: Locator) => {
  const top = await boxOf(
    page.getByRole("heading", { name: heading, exact: true, level: 2 })
  );
  const bottom = await boxOf(last);
  const x = top.x - 32;
  const y = top.y - 32;
  return {
    x,
    y,
    width: VIEWPORT.width - x,
    height: bottom.y + bottom.height + 32 - y,
  };
};

const library = (page: Page) => open(page, "/", "Everything");

const searchFor = async (page: Page, query: string): Promise<undefined> => {
  await open(page, "/", "Everything");
  const box = page.getByRole("combobox", { name: "Search everything" });
  await box.click();
  await box.pressSequentially(query, { delay: 40 });
  await page.waitForTimeout(2500);
  await page.keyboard.press("Escape");
  await settle(page);
};

const search = (page: Page) => searchFor(page, SEARCH_QUERY);

const openCard = async (page: Page) => {
  await open(page, "/", "Everything");
  await page.getByRole("button", { name: "Image: Fallingwater.jpg" }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor();
  await settle(page);
  return dialog;
};

const findAndOpen = async (page: Page, query: string, card: RegExp) => {
  await open(page, "/", "Everything");
  const box = page.getByRole("combobox", { name: "Search everything" });
  await box.click();
  await box.pressSequentially(query, { delay: 30 });
  await page.waitForTimeout(2000);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: card }).first().click();
  const dialog = page.getByRole("dialog").last();
  await dialog.waitFor();
  await settle(page);
  return dialog;
};

const PREPARE: Record<string, (page: Page) => Promise<Prepared | undefined>> = {
  library,
  search,
  "card-detail": async (page) => {
    const dialog = await openCard(page);
    return {
      clip: await boxOf(dialog),
      markers: [
        dialog.getByText("Tags", { exact: true }),
        dialog.getByText("Summary", { exact: true }),
        dialog.getByText("Colors", { exact: true }),
      ],
    };
  },
  "command-palette": async (page) => {
    await open(page, "/", "Everything");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Command palette" });
    await dialog.waitFor();
    await page.waitForTimeout(400);
  },
  "settings-account": (page) => open(page, "/settings", "Account"),
  import: async (page) => {
    await open(page, "/settings/data", "Import & export");
    await page.getByRole("combobox").first().click();
    await page.getByRole("listbox").waitFor();
    await page.waitForTimeout(300);
  },
  export: (page) => open(page, "/settings/data", "Import & export"),
  "connected-apps": (page) => open(page, "/settings/security", "Security"),
  "library-web": library,
  "search-web": async (page) => {
    await search(page);
    const main = await boxOf(page.locator("main"));
    return { clip: { x: main.x, y: 0, width: main.width, height: 600 } };
  },
  "organize-web": async (page) => ({ clip: await boxOf(await openCard(page)) }),
  "import-web": async (page) => {
    await open(page, "/settings/data", "Import & export");
    return {
      clip: await settingsColumn(
        page,
        "Import & export",
        page.getByText(/One export per week/)
      ),
    };
  },
  "connected-apps-web": async (page) => {
    await open(page, "/settings/security", "Security");
    return {
      clip: await settingsColumn(
        page,
        "Security",
        page.getByRole("region", { name: "Connected apps" })
      ),
    };
  },
  "card-types": async (page) => {
    await library(page);
    const main = await boxOf(page.locator("main"));
    return {
      clip: {
        x: main.x,
        y: 64,
        width: main.width,
        height: VIEWPORT.height - 64,
      },
    };
  },
  reader: async (page) => {
    const dialog = await findAndOpen(
      page,
      "Fallingwater",
      /^Link: Fallingwater/
    );
    await dialog.getByRole("radio", { name: "Read" }).waitFor();
    await dialog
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
      });
    await settle(page);
    return { clip: await boxOf(dialog) };
  },
  highlights: async (page) => {
    const dialog = await findAndOpen(
      page,
      "Fallingwater",
      /^Link: Fallingwater/
    );
    // Highlights are painted with the CSS Custom Highlight API, so find the
    // paragraph that holds the seeded quote instead of an element.
    const highlight = dialog
      .locator("article p")
      .filter({ hasText: "cantilevered, extending outward" })
      .first();
    await highlight.waitFor();
    await highlight.evaluate((mark) =>
      mark.scrollIntoView({ block: "center" })
    );
    await settle(page);
    return {
      clip: await boxOf(dialog),
      markers: [highlight, dialog.getByText(/^Highlights/).first()],
    };
  },
  "view-menu": async (page) => {
    await library(page);
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Revisit" }).waitFor();
    await page.waitForTimeout(300);
  },
  "pinned-cards": async (page) => {
    await library(page);
    const strip = page.locator("[data-pinned-strip] [data-card-id]");
    // Strip cards come first in the page, so the first grid card is the one
    // after them.
    while ((await strip.count()) < 3) {
      const pinned = await strip.count();
      await page.locator("[data-card-id]").nth(pinned).focus();
      await page.keyboard.press("p");
      await strip.nth(pinned).waitFor();
    }
    await page.evaluate(() =>
      (document.activeElement as HTMLElement | null)?.blur()
    );
    await page.mouse.move(0, 0);
    await settle(page);
  },
  folder: async (page) => {
    await library(page);
    await page.getByRole("link", { name: new RegExp(`^${FOLDER}`) }).click();
    await page.getByRole("heading", { name: FOLDER }).first().waitFor();
    await settle(page);
  },
  tags: (page) => open(page, "/tags", "Tags"),
  revisit: async (page) => {
    await library(page);
    await page.getByRole("button", { name: "View", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Revisit" }).click();
    const keep = page.getByRole("button", { name: /^Keep/ }).first();
    await keep.waitFor();
    for (let tries = 0; tries < 15; tries += 1) {
      await settle(page);
      if (await page.getByRole("dialog").last().locator("img").count()) {
        break;
      }
      await keep.click();
    }
  },
  "note-links": async (page) => ({
    clip: await boxOf(
      await findAndOpen(page, LINKS_NOTE, new RegExp(`^Text: ${LINKS_NOTE}`))
    ),
  }),
  "note-table": async (page) => {
    const dialog = await findAndOpen(
      page,
      TABLE_NOTE,
      new RegExp(`^Text: ${TABLE_NOTE}`)
    );
    await dialog.locator("table").first().waitFor();
    return { clip: await boxOf(dialog) };
  },
  "link-details": async (page) => {
    const dialog = await findAndOpen(
      page,
      "Fallingwater",
      /^Link: Fallingwater/
    );
    await dialog.getByRole("radio", { name: "Preview" }).click();
    await dialog.getByRole("button", { name: "More details" }).click();
    await settle(page);
    return {
      clip: await boxOf(dialog),
      markers: [
        dialog.getByText("About", { exact: true }),
        dialog.getByText("Archived copy", { exact: true }),
      ],
    };
  },
  "api-keys": (page) => open(page, "/settings/integrations", "Integrations"),
  language: async (page) => {
    await open(page, "/settings/appearance", "Appearance");
    const heading = page.getByText("Language", { exact: true });
    await page.getByRole("combobox").last().click();
    const list = page.getByRole("listbox");
    await list.waitFor();
    await page.waitForTimeout(300);
    const top = await boxOf(heading);
    return { clip: pad(union(top, await boxOf(list)), 40) };
  },
};

Object.assign(PREPARE, {
  "why-we-built-teak": (page: Page) => open(page, "/?type=image", "Everything"),
  "rediscovering-what-you-saved": async (page: Page) => {
    await open(page, "/?type=image", "Everything");
    await page
      .getByRole("button", { name: /^View\b/ })
      .first()
      .click();
    await page.getByRole("menuitemradio", { name: "Revisit" }).click();
    await page.getByRole("button", { name: /^Keep/ }).first().waitFor();
    await page.getByText("Image", { exact: true }).first().waitFor();
    await settle(page);
  },
  "search-by-meaning": (page: Page) =>
    open(page, "/?q=japanese%20prints", "Everything"),
  "build-a-moodboard-in-teak": async (page: Page) => {
    await library(page);
    await page.getByRole("link", { name: /^Moodboard/ }).click();
    await page.getByRole("heading", { name: "Moodboard" }).first().waitFor();
    await settle(page);
  },
  "small-features-in-teak": async (page: Page) => {
    await library(page);
    await page.keyboard.press("Shift+Slash");
    await page.getByRole("dialog").last().waitFor();
    await page.waitForTimeout(400);
  },
});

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
  const meta = yield* promised(`capturing ${shot.name}`, async () => {
    const page = await context.newPage();
    try {
      const prepared = (await prepare(page)) ?? {};
      await scrub(page, email);
      const clip = prepared.clip;
      const found: CaptureMeta = {};
      if (prepared.markers?.length) {
        found.markers = [];
        for (const [index, marker] of prepared.markers.entries()) {
          const box = await boxOf(marker);
          found.markers.push({
            n: index + 1,
            x: box.x - (clip?.x ?? 0),
            y: box.y + box.height / 2 - (clip?.y ?? 0),
          });
        }
      }
      await page.screenshot({
        path: captureFile(shot.name),
        clip,
        animations: "disabled",
      });
      return found;
    } finally {
      await page.close();
    }
  });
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
  const context = yield* promised("opening the browser", async () => {
    const opened = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      colorScheme: "light",
      locale: "en-US",
      timezoneId: "America/Los_Angeles",
      storageState: signedIn ? AUTH : undefined,
    });
    await opened.addInitScript(() => {
      const style = document.createElement("style");
      style.textContent = "*{scrollbar-width:none!important}";
      document.addEventListener("DOMContentLoaded", () =>
        document.head.append(style)
      );
    });
    return opened;
  });
  yield* promised("signing in", () => signIn(context, account));
  for (const shot of shots) {
    yield* capture(context, shot, account.email);
  }
}, Effect.scoped);

if (import.meta.main) {
  runScript(screenshotScript(captureAll(process.argv.slice(2))));
}

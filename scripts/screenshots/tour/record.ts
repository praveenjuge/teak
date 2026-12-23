import path from "node:path";
import { Console, Effect, FileSystem, Schedule } from "effect";
import type { CDPSession, Locator, Page } from "playwright-core";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  EMULATOR_COOKIE_PASSWORD,
} from "../../dev/local-stack/config.ts";
import { runScript } from "../../lib/runtime.ts";
import { currentStack } from "../../lib/stack-state.ts";
import { createWorkosTestSession } from "../../lib/workos-test-session.ts";
import {
  exec,
  execText,
  failed,
  launchBrowser,
  promised,
  ROOT,
  screenshotScript,
} from "../lib.ts";

/**
 * Records the tour video every new account gets, with its thumbnail and its
 * hover strip, from a new account on the local stack (`bun run dev --detach`).
 *
 * The page's clock moves one frame at a time, so the film is smooth however
 * slow the machine. The library in the film shows the tour's own thumbnail:
 * after a change to the library's look, run it twice.
 */

const ASSETS = path.join(ROOT, "apps/core-worker/assets/onboarding");
const FRAMES = path.join(import.meta.dir, ".cache");
const FPS = 30;
const VIEW = { width: 1280, height: 800 };
/** 1920 × 1200, as `onboardingCards.ts` says. */
const SCALE = 1.5;
const STRIP = { frames: 10, width: 360, height: 224 };

const step = <A>(run: () => Promise<A>) => promised("in the browser", run);

const signedInPage = Effect.gen(function* () {
  const urls = currentStack(ROOT).state?.urls;
  if (!urls) {
    return yield* failed("Start the stack first: bun run dev --detach");
  }
  const app = `${urls.appOrigin}/app`;
  const session = yield* Effect.acquireRelease(
    promised("making an account", () =>
      createWorkosTestSession({
        apiKey: EMULATOR_API_KEY,
        apiOrigin: urls.emulatorOrigin,
        clientId: EMULATOR_CLIENT_ID,
        cookiePassword: EMULATOR_COOKIE_PASSWORD,
        label: "tour",
        redirectUri: `${app}/callback`,
      })
    ),
    ({ cleanup }) => Effect.promise(cleanup)
  );
  const browser = yield* launchBrowser();
  const context = yield* step(() =>
    browser.newContext({
      colorScheme: "light",
      deviceScaleFactor: SCALE,
      locale: "en-US",
      viewport: VIEW,
    })
  );
  yield* step(() =>
    context.addCookies([
      {
        httpOnly: true,
        name: session.cookie.name,
        sameSite: "Lax",
        url: urls.appOrigin,
        value: session.cookie.value,
      },
    ])
  );
  const page = yield* step(() => context.newPage());
  yield* step(() => page.goto(`${app}/`, { waitUntil: "domcontentloaded" }));
  return page;
});

/** Films a page: every action also writes the frames it takes. */
const makeFilm = Effect.fnUntraced(function* (page: Page) {
  const fs = yield* FileSystem.FileSystem;
  const cdp: CDPSession = yield* step(() => page.context().newCDPSession(page));
  const open = new Set<unknown>();
  page.on("request", (request) => {
    if (
      ["document", "fetch", "image", "script", "xhr"].includes(
        request.resourceType()
      )
    ) {
      open.add(request);
    }
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));
  const at = { x: 860, y: 560 };
  let count = 0;

  /** Answers the page waits for arrive between two frames. */
  const answered = Effect.sync(() => open.size === 0).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("10 millis"),
      times: 150,
      until: (idle) => idle,
    })
  );

  /** Moves the page on by one frame: its timers, then its animations. */
  const tick = Effect.gen(function* () {
    yield* step(() => page.clock.runFor(1000 / FPS));
    yield* step(() =>
      page.evaluate(
        ({ ms, x, y }) => {
          for (const animation of document.getAnimations()) {
            if (animation.playState === "running" || animation.pending) {
              animation.pause();
            }
            if (animation.playState === "paused") {
              const end = Number(animation.effect?.getComputedTiming().endTime);
              const next = Number(animation.currentTime ?? 0) + ms;
              if (next >= end) {
                animation.finish();
              } else {
                animation.currentTime = next;
              }
            }
          }
          // The pointer stays above panels and menus, which open in the
          // browser's top layer.
          const pointer = document.querySelector<HTMLElement>("#tour-pointer");
          const last = [...document.querySelectorAll(":popover-open")].length;
          if (pointer) {
            pointer.style.translate = `${x}px ${y}px`;
            if (pointer.dataset.under !== String(last)) {
              pointer.dataset.under = String(last);
              pointer.hidePopover();
              pointer.showPopover();
            }
          }
        },
        { ms: 1000 / FPS, ...at }
      )
    );
  });

  const frame = Effect.gen(function* () {
    yield* answered;
    yield* tick;
    const { data } = yield* step(() =>
      cdp.send("Page.captureScreenshot", {
        clip: { ...VIEW, scale: SCALE, x: 0, y: 0 },
        format: "jpeg",
        optimizeForSpeed: true,
        quality: 96,
      })
    );
    yield* fs.writeFile(
      path.join(FRAMES, `${String(count).padStart(5, "0")}.jpg`),
      Buffer.from(data, "base64")
    );
    count += 1;
  });

  const hold = (seconds: number) =>
    Effect.repeat(frame, { times: Math.round(seconds * FPS) - 1 });

  const moveTo = Effect.fnUntraced(function* (
    target: Locator,
    spot: { x?: number; y?: number } = {}
  ) {
    const box = yield* step(() => target.boundingBox());
    if (!box) {
      return yield* failed(`Nothing to point at: ${target}`);
    }
    const from = { ...at };
    const to = {
      x: box.x + box.width * (spot.x ?? 0.5),
      y: box.y + box.height * (spot.y ?? 0.5),
    };
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const frames = Math.round(12 + distance / 45);
    for (let index = 1; index <= frames; index += 1) {
      const t = index / frames;
      const eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      at.x = from.x + (to.x - from.x) * eased;
      at.y = from.y + (to.y - from.y) * eased;
      yield* step(() => page.mouse.move(at.x, at.y));
      yield* frame;
    }
  });

  const press = (down: boolean) =>
    step(() =>
      page.evaluate((pressed) => {
        document
          .querySelector("#tour-pointer")
          ?.toggleAttribute("data-pressed", pressed);
      }, down)
    );

  const click = Effect.fnUntraced(function* (
    target: Locator,
    spot?: { x?: number; y?: number }
  ) {
    yield* moveTo(target, spot);
    yield* hold(0.1);
    yield* press(true);
    yield* step(() => page.mouse.down());
    yield* hold(0.1);
    yield* step(() => page.mouse.up());
    yield* press(false);
  });

  const type = Effect.fnUntraced(function* (text: string) {
    for (const letter of text) {
      yield* step(() => page.keyboard.type(letter));
      yield* hold(0.13);
    }
  });

  yield* step(() =>
    page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = `
        #tour-pointer { position: fixed; inset: 0 auto auto 0; margin: -13px;
          width: 26px; height: 26px; border: 2px solid #dc2626; border-radius: 50%;
          background: rgb(220 38 38 / 0.18); pointer-events: none; overflow: visible; }
        #tour-pointer[data-pressed] { scale: 0.78; background: rgb(220 38 38 / 0.5); }
        ::-webkit-scrollbar { display: none; }`;
      document.head.append(style);
      const pointer = document.createElement("div");
      pointer.id = "tour-pointer";
      pointer.popover = "manual";
      document.body.append(pointer);
      pointer.showPopover();
    })
  );
  return { click, hold, length: () => count, moveTo, type };
});

/** What the tour shows, as its card's notes tell it (`onboardingCards.ts`). */
const tour = Effect.fnUntraced(function* (page: Page) {
  const tile = (label: string) =>
    page.locator(`[data-card-id][aria-label="${label}"]`);
  const lily = tile("Image: Coral lily.webp");
  yield* step(() => lily.waitFor({ timeout: 60_000 }));
  // Its pictures and code are in before the clock stops.
  yield* step(() => page.waitForTimeout(6000));
  yield* step(() => page.clock.install());
  const film = yield* makeFilm(page);
  const search = page.getByRole("combobox");
  const clear = page.getByRole("button", { name: /clear/i }).first();
  const rest = page.getByRole("main");

  yield* film.hold(1.6);

  // A photo by its color.
  yield* film.click(search, { x: 0.3 });
  yield* film.hold(0.2);
  yield* film.type("orange");
  yield* film.hold(0.5);
  yield* step(() => page.keyboard.press("Enter"));
  yield* film.moveTo(rest, { x: 0.8, y: 0.6 });
  yield* film.hold(1.6);
  yield* film.click(clear);

  // A voice memo by a word in it: Escape closes the suggestions.
  yield* film.click(search, { x: 0.3 });
  yield* film.type("serif");
  yield* film.hold(0.4);
  yield* step(() => page.keyboard.press("Escape"));
  yield* film.moveTo(rest, { x: 0.8, y: 0.6 });
  yield* film.hold(1.6);
  yield* film.click(clear);
  yield* film.hold(0.4);

  // A folder that fills itself.
  yield* film.click(page.getByRole("link", { name: "Moodboard" }));
  yield* film.hold(1.8);
  yield* film.click(page.getByRole("link", { name: "Everything" }));
  yield* film.hold(0.5);

  // A card beside the library, then another.
  yield* film.click(lily);
  yield* film.hold(2.6);
  yield* film.click(tile("Palette: Sunset palette"));
  yield* film.hold(2);
  yield* film.click(page.getByRole("button", { name: "Close" }));
  yield* film.moveTo(rest, { x: 0.8, y: 0.7 });
  yield* film.hold(1.2);
  return film.length();
});

const ffmpeg = (...args: string[]) =>
  exec(["ffmpeg", "-v", "error", "-y", ...args]);

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(FRAMES, { force: true, recursive: true });
  yield* fs.makeDirectory(FRAMES, { recursive: true });
  const page = yield* signedInPage;
  const frames = yield* tour(page);
  const every = path.join(FRAMES, "%05d.jpg");
  const video = path.join(ASSETS, "find-anything-in-teak.mp4");
  yield* ffmpeg(
    ...["-framerate", String(FPS), "-i", every],
    ...["-c:v", "libx264", "-preset", "slow", "-crf", "20"],
    ...[
      "-vf",
      "format=gbrp,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    ],
    ...["-colorspace", "bt709", "-color_primaries", "bt709"],
    ...["-color_trc", "bt709", "-movflags", "+faststart", video]
  );
  yield* ffmpeg(
    ...["-i", path.join(FRAMES, "00000.jpg"), "-vf", "scale=1600:-1"],
    ...["-q:v", "3", path.join(ASSETS, "tour-thumbnail.jpg")]
  );
  const gap = Math.floor(frames / STRIP.frames);
  yield* ffmpeg(
    ...["-framerate", "1", "-i", every, "-frames:v", "1", "-q:v", "3", "-vf"],
    `select='not(mod(n-${Math.floor(gap / 2)},${gap}))',scale=${STRIP.width}:${STRIP.height},tile=${STRIP.frames}x1`,
    path.join(ASSETS, "tour-scrub.jpg")
  );
  const length = yield* execText(
    "ffprobe -v error -show_entries format=duration,size -of csv=p=0"
      .split(" ")
      .concat(video)
  );
  yield* Console.log(`Recorded ${frames} frames (seconds, bytes): ${length}`);
});

runScript(screenshotScript(Effect.scoped(main)));

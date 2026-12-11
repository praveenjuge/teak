import path from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { Base64 } from "effect/encoding";
import type { Page } from "playwright-core";
import { runScript } from "../../lib/runtime.ts";
import {
  exec,
  failed,
  launchBrowser,
  promised,
  ROOT,
  scopedPage,
  screenshotScript,
  WALLPAPER,
} from "../lib.ts";
import { FEATURE_GRAPHIC, PROMO_TILES, STORES, type StoreId } from "./shots.ts";

const root = ROOT;
const cache = path.join(import.meta.dir, ".cache");
const ink = "#253529";

/** A file as a data: URI, for pages set from HTML. */
const dataURI = Effect.fnUntraced(function* (file: string, type = "image/png") {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(file))) {
    return yield* failed(`Missing capture: ${path.relative(root, file)}`);
  }
  return `data:${type};base64,${Base64.encode(yield* fs.readFile(file))}`;
});

/** Frames a store's captures in its device with `asc screenshots frame`. */
const frameCaptures = Effect.fnUntraced(function* (id: StoreId) {
  const fs = yield* FileSystem.FileSystem;
  const store = STORES[id];
  if (!store.frame) {
    return yield* failed(`${id} has no device frame`);
  }
  const dir = path.join(cache, id);
  yield* fs.remove(dir, { recursive: true, force: true });
  yield* fs.makeDirectory(dir, { recursive: true });
  const { device, size } = store.frame;
  const screens = store.shots
    .map(
      ({ name }) => `  ${JSON.stringify(name)}:
    background: { type: transparent }
    content:
      - type: image
        asset: ${JSON.stringify(path.join(root, store.sourceDir, `${name}.png`))}
        frame: true
        position: ["50%", "50%"]
        scale: 1.0`
    )
    .join("\n");
  const config = path.join(dir, "koubou.yaml");
  yield* fs.writeFileString(
    config,
    `project:\n  name: teak\n  output_dir: framed\n  device: "${device}"\n  output_size: [${size.join(", ")}]\nscreenshots:\n${screens}\n`
  );
  yield* exec(
    [
      "asc",
      "screenshots",
      "frame",
      "--config",
      config,
      "--output-dir",
      path.join(dir, "receipts"),
    ],
    { cwd: dir }
  );
  const framed = new Map<string, string>();
  for (const { name } of store.shots) {
    const file = path.join(
      dir,
      "framed",
      device.replaceAll(" ", "_"),
      `${name}.png`
    );
    framed.set(name, yield* dataURI(file));
  }
  return framed;
});

// Allo, the web app's font, embedded so headlines never fall back.
const ALLO = path.join(
  root,
  "apps/web/src/styles/fonts/AlloVariableFriendly.woff2"
);

const base = (
  width: number,
  height: number,
  wallpaper: string,
  allo: string
) => `
  @font-face { font-family: "Allo"; src: url(${allo}) format("woff2"); font-weight: 100 900; }
  * { box-sizing: border-box; }
  body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; position: relative;
    font-family: "Allo", -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
    font-feature-settings: "ss01";
    background: #e4eadc; color: ${ink}; -webkit-font-smoothing: antialiased; }
  body::before { content: ''; position: absolute; inset: 0; background: url(${wallpaper}) center top/cover; }
  body::after { content: ''; position: absolute; inset: 0;
    background: linear-gradient(rgba(248,250,242,.28), rgba(248,250,242,.06) 40%, rgba(248,250,242,0)); }
  h1 { position: absolute; z-index: 2; left: 0; right: 0; margin: 0 auto; text-align: center;
    font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; text-wrap: balance; }
  .shot { position: absolute; z-index: 1; }
`;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

// Every headline sets in exactly two lines. data-max is the widest a
// headline may run; fitHeadline narrows it to the least width that still
// fits two lines, and text-wrap: balance evens them.
const headline = (text: string, max: number, tag = "h1") =>
  `<${tag} data-max="${max}">${escapeHtml(text)}</${tag}>`;

const pageFor = {
  mac: (text: string, capture: string, overlay?: string) => `
    <style>
      h1 { top: 26px; font-size: 34px; font-weight: 600; }
      .shot { top: 118px; left: 160px; width: 1120px; height: 756px;
        display: flex; align-items: center; justify-content: center; }
      .shot img { max-width: 100%; max-height: 100%; object-fit: contain;
        filter: drop-shadow(0 18px 30px rgba(25,40,28,.22)); }
      /* Captures are 2x, so half their pixel width is their real size. */
      .shot img.panel { position: absolute; top: 46%; left: 50%; max-width: none; max-height: none;
        transform: translate(-50%, -50%); filter: drop-shadow(0 28px 56px rgba(25,40,28,.34)); }
    </style>
    ${headline(text, 1000)}
    <div class="shot"><img src="${capture}">${overlay ? `<img class="panel" src="${overlay}">` : ""}</div>`,
  // A captured page with the popup hanging from its top-right corner, where
  // the toolbar button opens it, or a single capture of the web app.
  extension: (text: string, capture: string, overlay?: string) => `
    <style>
      h1 { top: 26px; font-size: 34px; font-weight: 600; }
      .shot { top: 124px; left: 0; right: 0; height: 646px;
        display: flex; align-items: flex-start; justify-content: center; }
      .frame { position: relative; height: 100%; }
      .frame img.page { height: 100%; display: block; border-radius: 14px;
        box-shadow: 0 0 0 1px rgba(25,40,28,.08), 0 22px 40px rgba(25,40,28,.26); }
      /* Captures are 2x, so half their pixel width is the popup's real size. */
      .frame img.panel { position: absolute; top: 14px; right: 22px; border-radius: 16px;
        box-shadow: 0 0 0 1px rgba(25,40,28,.1), 0 26px 52px rgba(25,40,28,.34); }
    </style>
    ${headline(text, 1000)}
    <div class="shot"><div class="frame"><img class="page" src="${capture}">${overlay ? `<img class="panel" src="${overlay}">` : ""}</div></div>`,
  raycast: (text: string, capture: string) => `
    <style>
      h1 { top: 24px; font-size: 30px; font-weight: 600; }
      .shot { top: 112px; left: 0; right: 0; margin: 0 auto; width: 750px; }
      /* Window captures are 2x, so 750px shows Raycast at its real size. */
      .shot img { width: 100%; display: block;
        filter: drop-shadow(0 22px 36px rgba(25,40,28,.3)); }
    </style>
    ${headline(text, 760)}
    <div class="shot"><img src="${capture}"></div>`,
  phone: (text: string, framed: string) => `
    <style>
      h1 { top: 64px; font-size: 40px; line-height: 1.08; }
      .shot { top: 196px; left: 0; right: 0; margin: 0 auto; width: 392px;
        filter: drop-shadow(0 24px 40px rgba(25,40,28,.28)); }
      .shot img { width: 100%; display: block; }
    </style>
    ${headline(text, 380)}
    <div class="shot"><img class="trim" src="${framed}"></div>`,
  tablet: (text: string, framed: string) => `
    <style>
      h1 { top: 64px; font-size: 52px; line-height: 1.08; }
      .shot { top: 216px; left: 0; right: 0; margin: 0 auto; width: 780px;
        filter: drop-shadow(0 30px 50px rgba(25,40,28,.28)); }
      .shot img { width: 100%; display: block; }
    </style>
    ${headline(text, 860)}
    <div class="shot"><img class="trim" src="${framed}"></div>`,
  android: (text: string, capture: string) => `
    <style>
      h1 { top: 44px; font-size: 30px; line-height: 1.1; }
      .shot { top: 140px; left: 0; right: 0; margin: 0 auto; width: 288px; padding: 8px;
        background: #1d1f1c; border-radius: 44px;
        box-shadow: inset 0 0 0 1.5px #4a4d48, 0 22px 40px rgba(25,40,28,.3); }
      .shot img { width: 100%; display: block; border-radius: 36px; }
      .shot::after { content: ''; position: absolute; top: 19px; left: 50%; width: 11px; height: 11px;
        margin-left: -5.5px; border-radius: 50%; background: #0b0c0b; }
    </style>
    ${headline(text, 310)}
    <div class="shot"><img src="${capture}"></div>`,
};

const trimImages = (page: Page) =>
  promised("trimming framed captures", () =>
    // biome-ignore lint/plugin/no-promise-code: runs in the page, which has no Effect.
    page.$$eval("img.trim", async (images) => {
      for (const image of images as HTMLImageElement[]) {
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext("2d");
        if (!context) {
          continue;
        }
        context.drawImage(image, 0, 0);
        const { data, width, height } = context.getImageData(
          0,
          0,
          canvas.width,
          canvas.height
        );
        let [top, left, bottom, right] = [height, width, 0, 0];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] > 8) {
              top = Math.min(top, y);
              bottom = Math.max(bottom, y);
              left = Math.min(left, x);
              right = Math.max(right, x);
            }
          }
        }
        const out = document.createElement("canvas");
        out.width = right - left + 1;
        out.height = bottom - top + 1;
        out.getContext("2d")?.drawImage(canvas, -left, -top);
        image.src = out.toDataURL("image/png");
        await image.decode();
      }
    })
  );

const fitHeadline = Effect.fnUntraced(function* (
  page: Page,
  text: string,
  selector = "h1"
) {
  const fit = yield* promised("fitting the headline", () =>
    page.$eval(selector, (element) => {
      const heading = element as HTMLElement;
      const max = Number(heading.dataset.max);
      const lineHeight = Number.parseFloat(
        getComputedStyle(heading).lineHeight
      );
      const setAt = (width: number) => {
        heading.style.width = `${width}px`;
        return {
          lines: Math.round(
            heading.getBoundingClientRect().height / lineHeight
          ),
          overflow: heading.scrollWidth > heading.clientWidth + 1,
        };
      };
      // A word wider than the box overflows instead of wrapping, so a width
      // fits only when it sets in two lines or fewer with nothing sticking out.
      const fits = (width: number) => {
        const { lines, overflow } = setAt(width);
        return lines <= 2 && !overflow;
      };
      if (!fits(max)) {
        return setAt(max);
      }
      let [low, high] = [1, max];
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (fits(middle)) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }
      // One pixel of slack so rounding never pushes a word to a third line.
      return setAt(Math.min(high + 1, max));
    })
  );
  if (fit.lines > 2 || fit.overflow) {
    return yield* failed(`Headline doesn't fit in two lines: ${text}`);
  }
  if (fit.lines < 2) {
    return yield* failed(`Headline must set in two lines, not one: ${text}`);
  }
});

/** Waits for every image to decode and every font to load. */
const settle = (page: Page) =>
  promised("waiting for images and fonts", () =>
    page.$$eval("img", (images) =>
      // biome-ignore lint/plugin/no-promise-code: runs in the page, which has no Effect.
      Promise.all((images as HTMLImageElement[]).map((image) => image.decode()))
    )
  ).pipe(
    Effect.andThen(
      promised("waiting for fonts", () =>
        page.evaluate(() => document.fonts.ready)
      )
    )
  );

const StoreConfig = Schema.fromJsonString(
  Schema.Struct({
    screenshots: Schema.Struct({
      iphone: Schema.Array(Schema.String),
      ipad: Schema.Array(Schema.String),
      mac: Schema.Array(Schema.String),
    }),
  })
);

const apple: Partial<Record<StoreId, string>> = {
  "apple-iphone": "APP_IPHONE_67",
  "apple-ipad": "APP_IPAD_PRO_3GEN_129",
  "apple-mac": "APP_DESKTOP",
};

/** Sets `html` on `page`, fits its headline and writes the PNG to `output`. */
const shoot = (
  page: Page,
  html: string,
  text: string,
  output: string,
  { selector = "h1", panels = false } = {}
) =>
  Effect.gen(function* () {
    const shot = path.relative(root, output);
    yield* promised(`setting ${shot}`, () => page.setContent(html));
    yield* settle(page);
    if (panels) {
      yield* promised("sizing panels", () =>
        page.$$eval("img.panel", (images) => {
          for (const panel of images as HTMLImageElement[]) {
            panel.style.width = `${panel.naturalWidth / 2}px`;
          }
        })
      );
      yield* trimImages(page);
    }
    yield* fitHeadline(page, text, selector);
    yield* promised(`rendering ${shot}`, () =>
      page.screenshot({ path: output })
    );
    yield* Console.log(`Rendered ${shot}`);
  });

const render = Effect.fn("renderStoreImages")(function* (requested: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const stores = (
    requested.length ? requested : Object.keys(STORES)
  ) as StoreId[];
  for (const id of stores) {
    if (!(id in STORES)) {
      return yield* failed(`Unknown store: ${id}`);
    }
  }

  const native = (yield* fs
    .readFileString(path.join(root, "apps/apple/store/store.config.json"))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(StoreConfig)),
      Effect.mapError((error) =>
        failed(`apps/apple/store/store.config.json: ${error.message}`)
      )
    )).screenshots;
  const configured: Partial<Record<StoreId, readonly string[]>> = {
    "apple-iphone": native.iphone,
    "apple-ipad": native.ipad,
    "apple-mac": native.mac,
  };
  for (const id of stores) {
    const listed = configured[id];
    const names = STORES[id].shots.map(({ name }) => `${name}.png`);
    if (listed && listed.join() !== names.join()) {
      return yield* failed(
        `The ${id} store config lists ${listed.join(", ")}, but shots.ts renders ${names.join(", ")}.`
      );
    }
  }

  const wallpaper = yield* dataURI(WALLPAPER, "image/jpeg");
  const allo = yield* dataURI(ALLO, "font/woff2");
  const framed = new Map<StoreId, Map<string, string>>();
  for (const id of stores) {
    if (STORES[id].frame) {
      framed.set(id, yield* frameCaptures(id));
    }
  }
  const capture = (id: StoreId, file: string) =>
    dataURI(path.join(root, STORES[id].sourceDir, `${file}.png`));

  yield* Effect.scoped(
    Effect.gen(function* () {
      const browser = yield* launchBrowser();
      for (const id of stores) {
        const store = STORES[id];
        const outputDir = path.join(root, store.outputDir);
        yield* fs.remove(outputDir, { recursive: true, force: true });
        yield* fs.makeDirectory(outputDir, { recursive: true });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const page = yield* scopedPage(browser, {
              viewport: store.viewport,
              deviceScaleFactor: store.scale,
            });
            for (const {
              name,
              headline: text,
              source,
              overlay,
            } of store.shots) {
              const image =
                framed.get(id)?.get(name) ??
                (yield* capture(id, source ?? name));
              const over = overlay ? yield* capture(id, overlay) : undefined;
              yield* shoot(
                page,
                `<style>${base(store.viewport.width, store.viewport.height, wallpaper, allo)}</style>${pageFor[store.layout](text, image, over)}`,
                text,
                path.join(outputDir, `${name}.png`),
                { panels: true }
              );
            }
          })
        );
      }

      if (stores.includes("android")) {
        const shot = yield* capture("android", FEATURE_GRAPHIC.capture);
        const logo = yield* dataURI(
          path.join(root, "apps/docs/public/favicon.svg"),
          "image/svg+xml"
        );
        yield* Effect.scoped(
          Effect.gen(function* () {
            const page = yield* scopedPage(browser, {
              viewport: { width: 1024, height: 500 },
            });
            yield* shoot(
              page,
              featureGraphicHtml({ allo, logo, shot, wallpaper }),
              FEATURE_GRAPHIC.headline,
              path.join(root, FEATURE_GRAPHIC.output),
              { selector: "h2" }
            );
          })
        );
      }

      // Chrome Web Store promo tiles: the wordmark and the tagline, and on
      // the marquee the real popup beside them.
      if (stores.includes("extension")) {
        const wordmark = yield* dataURI(
          path.join(root, "apps/docs/public/logos/logo-light.svg"),
          "image/svg+xml"
        );
        const popup = yield* capture("extension", PROMO_TILES.capture);
        for (const { name, size } of PROMO_TILES.tiles) {
          const [width, height] = size;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const page = yield* scopedPage(browser, {
                viewport: { width, height },
                deviceScaleFactor: 1,
              });
              yield* shoot(
                page,
                promoTileHtml({
                  allo,
                  height,
                  popup,
                  wallpaper,
                  width,
                  wordmark,
                }),
                PROMO_TILES.headline,
                path.join(root, PROMO_TILES.outputDir, `${name}.png`),
                { selector: "h2" }
              );
            })
          );
        }
      }
    })
  );

  for (const id of stores) {
    const deviceType = apple[id];
    if (deviceType) {
      yield* exec([
        "asc",
        "screenshots",
        "validate",
        "--path",
        path.join(root, STORES[id].outputDir),
        "--device-type",
        deviceType,
        "--output",
        "json",
      ]);
      yield* Console.log(`asc validated ${id} (${deviceType}).`);
    }
  }
});

const featureGraphicHtml = ({
  allo,
  logo,
  shot,
  wallpaper,
}: {
  allo: string;
  logo: string;
  shot: string;
  wallpaper: string;
}) => `
      <style>${base(1024, 500, wallpaper, allo)}
        .scrim { position: absolute; z-index: 1; inset: 0;
          background: linear-gradient(90deg, rgba(246,248,240,.94) 0, rgba(246,248,240,.82) 46%, rgba(246,248,240,0) 70%); }
        .copy { position: absolute; z-index: 2; left: 72px; top: 0; bottom: 0; width: 520px;
          display: flex; flex-direction: column; justify-content: center; }
        .copy img { width: 84px; height: 84px; margin-bottom: 26px; }
        h2 { margin: 0; font-size: 54px; line-height: 1.04; letter-spacing: -0.02em; font-weight: 700;
          text-wrap: balance; }
        p { margin: 18px 0 0; font-size: 24px; letter-spacing: -0.01em; opacity: .8; }
        .shot { top: 56px; right: 92px; width: 262px; padding: 7px; background: #1d1f1c;
          border-radius: 40px; transform: rotate(4deg);
          box-shadow: inset 0 0 0 1.5px #4a4d48, 0 22px 44px rgba(25,40,28,.32); }
        .shot img { width: 100%; display: block; border-radius: 33px; }
      </style>
      <div class="scrim"></div>
      <div class="copy"><img src="${logo}">${headline(FEATURE_GRAPHIC.headline, 520, "h2")}<p>${escapeHtml(FEATURE_GRAPHIC.subtitle)}</p></div>
      <div class="shot"><img src="${shot}"></div>`;

const promoTileHtml = ({
  allo,
  height,
  popup,
  wallpaper,
  width,
  wordmark,
}: {
  allo: string;
  height: number;
  popup: string;
  wallpaper: string;
  width: number;
  wordmark: string;
}) => {
  const marquee = width > 1000;
  return `
        <style>${base(width, height, wallpaper, allo)}
          .copy { position: absolute; z-index: 2; top: 0; bottom: 0;
            display: flex; flex-direction: column; justify-content: center; }
          h2 { margin: 0; letter-spacing: -0.02em; line-height: 1.06; font-weight: 700; text-wrap: balance; }
          .scrim { position: absolute; z-index: 1; inset: 0; background: ${
            marquee
              ? "linear-gradient(90deg, rgba(246,248,240,.94) 0, rgba(246,248,240,.82) 42%, rgba(246,248,240,0) 64%)"
              : "radial-gradient(ellipse 72% 70% at 50% 50%, rgba(246,248,240,.92) 0, rgba(246,248,240,.8) 55%, rgba(246,248,240,.35) 100%)"
          }; }
          ${
            marquee
              ? `.copy { left: 112px; width: 640px; align-items: flex-start; }
                 .copy img { width: 200px; margin-bottom: 34px; }
                 h2 { font-size: 68px; }
                 .shot { top: 70px; right: 140px; width: 420px; border-radius: 20px;
                   box-shadow: 0 0 0 1px rgba(25,40,28,.1), 0 28px 56px rgba(25,40,28,.34); }`
              : `.copy { left: 0; right: 0; align-items: center; text-align: center; }
                 .copy img { width: 128px; margin-bottom: 20px; }
                 h2 { font-size: 36px; }`
          }
        </style>
        <div class="scrim"></div>
        <div class="copy"><img src="${wordmark}">${headline(PROMO_TILES.headline, marquee ? 640 : 380, "h2")}</div>
        ${marquee ? `<img class="shot" src="${popup}">` : ""}`;
};

if (import.meta.main) {
  runScript(screenshotScript(render(process.argv.slice(2))));
}

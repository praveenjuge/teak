import path from "node:path";
import { pathToFileURL } from "node:url";
import { Console, Effect, FileSystem, Schema } from "effect";
import { Base64 } from "effect/encoding";
import type { Page } from "playwright-core";
import { runScript } from "../../lib/runtime.ts";
import {
  failed,
  launchBrowser,
  promised,
  ROOT,
  scopedPage,
  screenshotScript,
  WALLPAPER,
} from "../lib.ts";
import { CACHE, type CaptureMeta, captureFile, VIEWPORT } from "./common.ts";
import { MOCK_CSS, renderMock } from "./mocks.ts";
import { DOCS_IMAGES, SHOTS, type Shot } from "./shots.ts";

/**
 * Frames every shot on the meadow at 1600 × 1000 and writes it as WebP.
 * Web shots need `capture.ts` first; mocks render from HTML alone. Pass shot
 * names to render only those.
 */

export const SIZE = { width: 1600, height: 1000 };
const WINDOW = { left: 112, top: 70, width: 1376, height: 860 };
const QUALITY = 0.86;

const file = (relative: string) =>
  pathToFileURL(path.join(ROOT, relative)).href;

const base = () => `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: "Allo"; font-weight: 100 900;
    src: url("${file("apps/docs/public/fonts/AlloVariableFriendly.woff2")}") format("woff2"); }
  @font-face { font-family: "Allo"; font-weight: 400; font-style: italic;
    src: url("${file("apps/docs/public/fonts/Allo-Oblique.woff2")}") format("woff2"); }
  :root {
    --fg: oklch(0.13 0.028 261.692); --muted: oklch(0.551 0.027 264.364);
    --border: oklch(0.928 0.006 264.531); --secondary: oklch(0.967 0.003 264.542);
    --primary: oklch(0.58 0.22 27); --primary-dark: oklch(0.7 0.19 27);
    --bg-dark: oklch(0.16 0.03 262); --ink-dark: oklch(0.96 0.005 250); --muted-dark: oklch(0.707 0.022 261.325);
    --mono: "JetBrains Mono", "SF Mono", Menlo, ui-monospace, monospace;
  }
  * { box-sizing: border-box; }
  body { margin: 0; width: ${SIZE.width}px; height: ${SIZE.height}px; overflow: hidden; position: relative;
    font-family: "Allo", system-ui, sans-serif; font-feature-settings: "ss01"; color: var(--fg); -webkit-font-smoothing: antialiased;
    background: #e4eadc url("${pathToFileURL(WALLPAPER).href}") center / cover; }
  body::before { content: ""; position: absolute; inset: 0;
    background: linear-gradient(rgba(248,250,242,.32), rgba(248,250,242,.08) 45%, rgba(248,250,242,0)); }
  .window { position: absolute; left: ${WINDOW.left}px; top: ${WINDOW.top}px; width: ${WINDOW.width}px;
    height: ${WINDOW.height}px; border-radius: 20px; overflow: hidden; background: #fff;
    box-shadow: 0 32px 70px -12px rgba(25,40,28,.38), 0 0 0 1px rgba(25,40,28,.1); }
  .shot { display: block; width: 100%; height: 100%; }
  .panel { position: absolute; border-radius: 22px; overflow: hidden; background: #fff;
    box-shadow: 0 32px 70px -12px rgba(25,40,28,.4), 0 0 0 1px rgba(25,40,28,.1); }
  .marker { position: absolute; z-index: 3; width: 46px; height: 46px; border-radius: 50%;
    background: var(--primary); color: #fff; font: 700 23px/1 "Allo", sans-serif;
    display: grid; place-items: center; border: 3px solid #fff;
    box-shadow: 0 8px 18px rgba(30,20,20,.3); transform: translate(-50%, -50%); }
  ${MOCK_CSS}
</style>`;

const markers = (
  meta: {
    readonly markers?:
      CaptureMeta["markers"] | readonly { n: number; x: number; y: number }[];
  },
  left: number,
  top: number,
  scale: number
) =>
  (meta.markers ?? [])
    .map(
      ({ n, x, y }) =>
        `<div class="marker" style="left:${left + x * scale - 30}px;top:${top + y * scale}px">${n}</div>`
    )
    .join("");

/** A 2x PNG's size in CSS pixels, from its IHDR chunk. */
const pngSize = Effect.fnUntraced(function* (png: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(png))) {
    return yield* failed(
      `Missing capture: ${path.relative(ROOT, png)}: run capture.ts first`
    );
  }
  const view = new DataView((yield* fs.readFile(png)).buffer);
  return {
    width: view.getUint32(16) / 2,
    height: view.getUint32(20) / 2,
  };
});

const rawSize = (png: string) =>
  Effect.map(pngSize(png), ({ width, height }) => {
    const scale = Math.min(1, SIZE.width / (width * 2));
    return {
      width: Math.round(width * 2 * scale),
      height: Math.round(height * 2 * scale),
    };
  });

const Meta = Schema.fromJsonString(
  Schema.Struct({
    markers: Schema.optional(
      Schema.Array(
        Schema.Struct({ n: Schema.Number, x: Schema.Number, y: Schema.Number })
      )
    ),
  })
);

const webHtml = Effect.fnUntraced(function* (
  shot: Extract<Shot, { kind: "web" }>
) {
  const fs = yield* FileSystem.FileSystem;
  const png = captureFile(shot.name);
  const { width, height } = yield* pngSize(png);
  const src = pathToFileURL(png).href;
  const meta = yield* fs
    .readFileString(path.join(CACHE, `${shot.name}.json`))
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Meta)),
      Effect.mapError((error) =>
        failed(`${shot.name}.json: ${error.message}: run capture.ts again`)
      )
    );
  if (shot.layout === "window") {
    const scale = WINDOW.width / VIEWPORT.width;
    return `<div class="window"><img class="shot" src="${src}"></div>${markers(meta, WINDOW.left, WINDOW.top, scale)}`;
  }
  const scale = Math.min(WINDOW.width / width, WINDOW.height / height, 1.7);
  const w = width * scale;
  const h = height * scale;
  const left = (SIZE.width - w) / 2;
  const top = (SIZE.height - h) / 2;
  return `<div class="panel" style="left:${left}px;top:${top}px;width:${w}px;height:${h}px"><img class="shot" src="${src}"></div>${markers(meta, left, top, scale)}`;
});

const settle = (page: Page) =>
  promised(
    "waiting for images and fonts",
    () =>
      /* eslint-disable teak/no-promise-code -- runs in the page, which has no Effect. */
      page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          [...document.images].map((image) =>
            image.decode().catch(() => undefined)
          )
        );
        const urls = [
          ...document.querySelectorAll<HTMLElement>("[style*='url(']"),
        ]
          .map(
            (el) => /url\(['"]?(.*?)['"]?\)/.exec(el.style.backgroundImage)?.[1]
          )
          .filter((url): url is string => Boolean(url));
        await Promise.all(
          urls.map(
            (url) =>
              new Promise((resolve) => {
                const image = new Image();
                image.onload = resolve;
                image.onerror = resolve;
                image.src = url;
              })
          )
        );
      })
    /* eslint-enable teak/no-promise-code */
  );

/** Encodes a picture as WebP in the page's canvas, cropped and resized. */
export const toWebp = (
  page: Page,
  picture: Uint8Array,
  options: { crop?: [number, number, number, number]; width?: number } = {}
) =>
  promised("encoding WebP", () =>
    page.evaluate(
      // eslint-disable-next-line teak/no-promise-code -- runs in the page, which has no Effect.
      async ({ base64, crop, quality, width }) => {
        const image = new Image();
        // The browser reads the real type from the bytes.
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        const [x, y, w, h] = crop ?? [
          0,
          0,
          image.naturalWidth,
          image.naturalHeight,
        ];
        canvas.width = width ?? w;
        canvas.height = Math.round((h * canvas.width) / w);
        const context = canvas.getContext("2d");
        if (context) {
          context.imageSmoothingQuality = "high";
          context.drawImage(
            image,
            x,
            y,
            w,
            h,
            0,
            0,
            canvas.width,
            canvas.height
          );
        }
        return canvas.toDataURL("image/webp", quality);
      },
      { base64: Base64.encode(picture), quality: QUALITY, ...options }
    )
  ).pipe(
    Effect.flatMap((dataUrl) =>
      Effect.fromResult(
        Base64.decode(dataUrl.slice(dataUrl.indexOf(",") + 1))
      ).pipe(Effect.mapError((error) => failed(error.message)))
    )
  );

const render = Effect.fn("renderDocsImages")(function* (wanted: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const shots = SHOTS.filter(
    (shot) => !wanted.length || wanted.includes(shot.name)
  );
  const unknown = wanted.filter(
    (name) => !SHOTS.some((shot) => shot.name === name)
  );
  if (unknown.length) {
    return yield* failed(`Unknown shots: ${unknown.join(", ")}`);
  }
  const htmlDir = path.join(CACHE, "html");
  yield* fs.makeDirectory(htmlDir, { recursive: true });
  const browser = yield* launchBrowser({
    args: ["--allow-file-access-from-files"],
  });
  const page = yield* scopedPage(browser, {
    viewport: SIZE,
    deviceScaleFactor: 1,
  });
  const library = pathToFileURL(captureFile("library")).href;
  for (const shot of shots) {
    const raw = shot.kind === "web" && shot.layout === "raw";
    const size = raw ? yield* rawSize(captureFile(shot.name)) : SIZE;
    const body = raw
      ? `<body style="width:${size.width}px;height:${size.height}px;background:#fff"><img class="shot" src="${pathToFileURL(captureFile(shot.name)).href}"></body>`
      : `<body>${shot.kind === "web" ? yield* webHtml(shot) : yield* Effect.fromResult(renderMock(shot.mock, { library }))}</body>`;
    const html = path.join(htmlDir, `${shot.name}.html`);
    const backdrop = shot.backdrop
      ? `<style>body{background:linear-gradient(135deg,${shot.backdrop[0]},${shot.backdrop[1]})}body::before{display:none}.window,.panel,.diagram{box-shadow:0 0 0 1px rgba(15,23,42,.08),0 1px 2px rgba(15,23,42,.06),0 6px 16px -8px rgba(15,23,42,.14)}</style>`
      : "";
    yield* fs.writeFileString(
      html,
      `${base()}${raw ? "<style>body::before{display:none}</style>" : ""}${backdrop}${body}`
    );
    yield* promised(`sizing ${shot.name}`, () => page.setViewportSize(size));
    yield* promised(`opening ${shot.name}`, () =>
      page.goto(pathToFileURL(html).href)
    );
    yield* settle(page);
    const png = yield* promised(`rendering ${shot.name}`, () =>
      page.screenshot({ type: "png" })
    );
    const out = path.join(ROOT, shot.out ?? DOCS_IMAGES, `${shot.name}.webp`);
    yield* fs.makeDirectory(path.dirname(out), { recursive: true });
    const webp = yield* toWebp(page, png);
    yield* fs.writeFile(out, webp);
    yield* Console.log(
      `rendered ${path.relative(ROOT, out)} (${Math.round(webp.length / 1024)} KB)`
    );
  }
}, Effect.scoped);

if (import.meta.main) {
  runScript(screenshotScript(render(process.argv.slice(2))));
}

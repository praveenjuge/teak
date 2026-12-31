import { TEAK_APP_URL } from "@teak/shared/web/webRoutes";
import * as HtmlServer from "effect/ui/html/HtmlServer";
import type { DehydratedEntry } from "@/lib/appStore/store";
import { LAY_OUT_GRID } from "@/components/grids/firstLayout";
import { APP_BACKGROUND_COLOR } from "@/lib/appTheme";
import { EARLY_SHORTCUTS } from "@/lib/earlyShortcuts";
import type { PageData, ScreenData } from "@/lib/pageData";
import { filesOrigin } from "@/lib/public-env";
import { SCREEN_ARRIVED } from "@/lib/screenArrival";
import { TOKEN_SCRIPT } from "@/lib/share/appPages";
import { THEME_FROM_STORAGE } from "@/lib/theme";
import alloFont from "@/styles/fonts/Allo-latin.woff2?url";
import appCss from "@/styles/globals.css?url";

const DESCRIPTION =
  "Save links, notes and files in a private Teak library. Search by topic, color or text in an image.";
const TAIL = "</body></html>";

const attribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

const tag = (name: string, attributes: Readonly<Record<string, string>>) =>
  `<${name} ${Object.entries(attributes)
    .map(([key, value]) => `${key}="${attribute(value)}"`)
    .join(" ")}>`;
const meta = (attributes: Readonly<Record<string, string>>) =>
  tag("meta", attributes);
const link = (attributes: Readonly<Record<string, string>>) =>
  tag("link", attributes);

/**
 * Puts the streamed screen in the page, unless the app is already running
 * there: then it only says the answers are in, and the app draws them.
 */
const SHOW_SCREEN = `(()=>{const t=document.getElementById("screen-html");if(!window.__teakRunning){document.getElementById("app").replaceChildren(t.content);${LAY_OUT_GRID};if(t.dataset.title)document.title=t.dataset.title}t.remove();dispatchEvent(new Event("${SCREEN_ARRIVED}"))})()`;

const FILES_ORIGIN = filesOrigin();

const headTags = (
  scripts: readonly string[],
  styles: readonly string[],
  nonce: string
) =>
  [
    meta({ charset: "utf-8" }),
    meta({
      name: "viewport",
      content: "width=device-width, initial-scale=1",
    }),
    meta({ name: "description", content: DESCRIPTION }),
    meta({ property: "og:title", content: "Teak" }),
    meta({ property: "og:description", content: DESCRIPTION }),
    meta({
      property: "og:image",
      content: `${TEAK_APP_URL}/opengraph-image.png`,
    }),
    meta({ property: "og:image:width", content: "1500" }),
    meta({ property: "og:image:height", content: "788" }),
    meta({
      property: "og:image:alt",
      content:
        'Teak logo below the words "Personal knowledge hub for creative minds."',
    }),
    meta({ name: "twitter:card", content: "summary_large_image" }),
    meta({
      name: "theme-color",
      media: "(prefers-color-scheme: light)",
      content: APP_BACKGROUND_COLOR.light,
    }),
    meta({
      name: "theme-color",
      media: "(prefers-color-scheme: dark)",
      content: APP_BACKGROUND_COLOR.dark,
    }),
    link({ rel: "stylesheet", href: appCss }),
    ...styles.map((href) => link({ rel: "stylesheet", href })),
    link({
      rel: "preload",
      href: alloFont,
      as: "font",
      type: "font/woff2",
      crossorigin: "anonymous",
    }),
    link({ rel: "icon", href: "/app/favicon.ico", sizes: "48x48" }),
    link({ rel: "icon", href: "/app/icon.svg", type: "image/svg+xml" }),
    link({ rel: "apple-touch-icon", href: "/app/apple-icon.png" }),
    link({ rel: "manifest", href: "/app/manifest.webmanifest" }),
    link({ rel: "dns-prefetch", href: FILES_ORIGIN }),
    link({ rel: "preconnect", href: FILES_ORIGIN }),
    ...scripts.map((href) => link({ rel: "modulepreload", href })),
    // Before the first paint, so a dark page never flashes white.
    `<script nonce="${nonce}">${THEME_FROM_STORAGE}</script>`,
    `<script nonce="${nonce}">${EARLY_SHORTCUTS}</script>`,
  ].join("");

/** The files a page needs from the start, for its `Link` header. */
export const pageHints = (scripts: readonly string[]) =>
  [
    `<${appCss}>; rel=preload; as=style`,
    `<${alloFont}>; rel=preload; as=font; type="font/woff2"; crossorigin`,
    `<${FILES_ORIGIN}>; rel=preconnect`,
    ...scripts.map((href) => `<${href}>; rel=preload; as=script; crossorigin`),
  ].join(", ");

const json = (id: string, value: object) =>
  `<script type="application/json" id="${id}">${HtmlServer.serializeState(value as never)}</script>`;

/**
 * The page, in the two pieces a stream sends: everything up to the end of the
 * body, then the end. What streams goes between them.
 */
export const pageDocument = (
  rendered: HtmlServer.Rendered<unknown>,
  {
    data,
    entry,
    nonce,
    scripts,
    styles,
  }: {
    readonly data: PageData;
    readonly entry: string;
    readonly nonce: string;
    readonly scripts: readonly string[];
    readonly styles: readonly string[];
  }
): readonly [start: string, end: string] => {
  const template = `<!doctype html><html><head>${headTags([...new Set([entry, ...scripts])], styles, nonce)}</head><body><div id="app"><!--app-html--></div><script nonce="${nonce}">${LAY_OUT_GRID}</script><div aria-live="polite" id="toasts"></div>${json("page", { ...data, session: { ...data.session, accessToken: "" } })}${TOKEN_SCRIPT}${HtmlServer.serializeState(data.session.accessToken as never)}</script>${TAIL}`;
  const page = HtmlServer.document(template, rendered, { nonce });
  // Last, so the app and its state are there when it runs, and `async`, so it
  // doesn't wait for the rest of a page that still streams.
  const run = `<script async type="module" src="${attribute(entry)}"></script>`;
  return [page.slice(0, -TAIL.length) + run, TAIL];
};

/** The screen's HTML and answers, for the stream. */
export const screenPiece = (
  { head, html, state }: HtmlServer.Rendered<unknown>,
  entries: readonly DehydratedEntry[],
  nonce: string
) => {
  const title = /<title[^>]*>([^<]*)<\/title>/.exec(head)?.[1];
  return `<template id="screen-html"${title ? ` data-title="${title.replaceAll('"', "&quot;")}"` : ""}>${html}</template>${json("screen", { entries, state } satisfies ScreenData)}<script nonce="${nonce}">${SHOW_SCREEN}</script>`;
};

import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { FOCUS_COMPOSER_PARAM } from "../libraryViews";
import {
  APP_ASSETS_CACHE,
  APP_ASSETS_LIMIT,
  APP_ASSETS_MESSAGE,
} from "./appAssets";
import {
  APP_PAGE_PATH,
  APP_PAGES_CACHE,
  APP_PAGES_LIMIT,
  APP_PAGES_MAX_AGE_MS,
  APP_SESSION_PATH,
  FORGET_PAGES_MESSAGE,
  FRESH_PAGE_HEADER,
  KEEP_PAGE_MESSAGE,
  PAGE_GONE_STATUS,
  TOKEN_SCRIPT,
} from "./appPages";
import {
  SHARE_ACTION_PATH,
  SHARE_CACHE,
  SHARE_ENCODED_BUDGET,
  SHARE_FILE_NAME_HEADER,
  SHARE_FILE_PREFIX,
  SHARE_FILES_FIELD,
  SHARE_FILES_MAX_AGE_MS,
  SHARE_FILES_MISSING,
  SHARE_FILES_PARAM,
  SHARE_TEXT_FIELDS,
} from "./sharedContent";

/**
 * The service worker's source, served at `/app/sw.js`:
 *
 * - Shares: takes a POST from the system share sheet, keeps its files in Cache
 *   Storage, and opens the library with the text in the URL.
 * - The app's code: files under `/app/assets` are fingerprinted, so it answers
 *   them from its own cache first. That outlasts the browser's HTTP cache, and
 *   older files stay for a tab still running the previous deploy.
 * - Library pages: it keeps the last few, without their access token, and shows
 *   one at once while it asks the server for the page again (lib/savedPage.ts).
 *   A reload always waits for the server. Signing in or out, and a page the
 *   server answers with a redirect, delete all of them.
 */
export const shareWorkerSource = `"use strict";
const CACHE = ${JSON.stringify(SHARE_CACHE)};
const PREFIX = ${JSON.stringify(SHARE_FILE_PREFIX)};
const MAX_AGE = ${SHARE_FILES_MAX_AGE_MS};
const TEXT_FIELDS = ${JSON.stringify(SHARE_TEXT_FIELDS)};
const BUDGET = ${JSON.stringify(SHARE_ENCODED_BUDGET)};
const COMPOSE = ${JSON.stringify(FOCUS_COMPOSER_PARAM)};
const ASSETS = ${JSON.stringify(APP_ASSETS_CACHE)};
const ASSETS_PATH = ${JSON.stringify(`${APP_BASE_PATH}/assets/`)};
const ASSETS_LIMIT = ${APP_ASSETS_LIMIT};
const ASSETS_MESSAGE = ${JSON.stringify(APP_ASSETS_MESSAGE)};

const PAGES = ${JSON.stringify(APP_PAGES_CACHE)};
const PAGES_LIMIT = ${APP_PAGES_LIMIT};
const PAGES_MAX_AGE = ${APP_PAGES_MAX_AGE_MS};
const PAGE_PATH = ${APP_PAGE_PATH};
const SESSION_PATH = ${APP_SESSION_PATH};
const TOKEN_SCRIPT = ${JSON.stringify(TOKEN_SCRIPT)};
const KEPT_AT = "x-teak-kept-at";

const prune = async () => {
  const cache = await caches.open(CACHE);
  for (const request of await cache.keys()) {
    const id = new URL(request.url).pathname.slice(PREFIX.length).split("/")[0];
    const savedAt = Number(id.split("-")[0]);
    if (!(Date.now() - savedAt < MAX_AGE)) await cache.delete(request);
  }
};

// The same cut as fitSharedText in sharedContent.ts, which a test keeps in step.
const encodedLength = (char) => {
  try {
    return encodeURIComponent(char).length;
  } catch {
    return 9;
  }
};
const cut = (value, budget) => {
  let used = 0;
  let end = 0;
  for (const char of value) {
    const size = encodedLength(char);
    if (used + size > budget) break;
    used += size;
    end += char.length;
  }
  return [value.slice(0, end), used];
};
const fit = (form) => {
  const read = (field) => {
    const value = form.get(field);
    return typeof value === "string" ? value.trim() : "";
  };
  const [url, urlSize] = cut(read("url"), BUDGET.url);
  const [title, titleSize] = cut(read("title"), BUDGET.title);
  const [text] = cut(read("text"), BUDGET.total - urlSize - titleSize);
  return { title, text, url };
};

const library = (params) =>
  Response.redirect(new URL(${JSON.stringify(`${APP_BASE_PATH}/?`)} + params.toString(), self.location.origin).href, 303);

const share = async (request) => {
  const form = await request.formData();
  const params = new URLSearchParams({ [COMPOSE]: "1" });
  const fitted = fit(form);
  for (const field of TEXT_FIELDS) {
    if (fitted[field]) params.set(field, fitted[field]);
  }
  const files = form.getAll(${JSON.stringify(SHARE_FILES_FIELD)}).filter((file) => typeof file !== "string" && file.size > 0);
  if (files.length > 0) {
    params.set(${JSON.stringify(SHARE_FILES_PARAM)}, await keep(files));
  }
  return library(params);
};

// Keeps the files under a new id, or says they're missing (a full quota, say);
// the text goes to the composer either way.
const keep = async (files) => {
  const id = Date.now() + "-" + crypto.randomUUID();
  try {
    await prune();
    const cache = await caches.open(CACHE);
    await Promise.all(files.map((file, index) => cache.put(PREFIX + id + "/" + index, new Response(file, {
      headers: {
        "content-type": file.type || "application/octet-stream",
        ${JSON.stringify(SHARE_FILE_NAME_HEADER)}: encodeURIComponent(file.name),
      },
    }))));
    return id;
  } catch {
    const cache = await caches.open(CACHE).catch(() => null);
    for (const index of files.keys()) await cache?.delete(PREFIX + id + "/" + index).catch(() => false);
    return ${JSON.stringify(SHARE_FILES_MISSING)};
  }
};

const isAsset = (url) =>
  url.origin === self.location.origin && url.pathname.startsWith(ASSETS_PATH);

// Drops the oldest entries once there are more than \`limit\`.
const trim = async (cache, limit) => {
  const keys = await cache.keys();
  for (const request of keys.slice(0, Math.max(0, keys.length - limit))) {
    await cache.delete(request);
  }
};

// A cache deletes the old copy before it writes the new one, so writes to one
// address take turns and a visit waits for its page's (keptPage).
const writes = new Map();
const inTurn = (href, write) => {
  const turn = (writes.get(href) ?? Promise.resolve()).catch(() => undefined).then(write);
  const done = () => {
    if (writes.get(href) === turn) writes.delete(href);
  };
  writes.set(href, turn);
  turn.then(done, done);
  return turn;
};

// A file's name changes with its content, so a kept one is never written again.
const keepAsset = async (cache, href, response) => {
  if (!response.ok || response.type !== "basic") return;
  await inTurn(href, async () => {
    if (!(await cache.match(href))) await cache.put(href, response);
  });
  await trim(cache, ASSETS_LIMIT);
};

const asset = async (request) => {
  const cache = await caches.open(ASSETS);
  const kept = await cache.match(request);
  if (kept) return kept;
  // During rollout an older edge can return the site's 404 page with the
  // immutable asset headers. Revalidate once before asking the app to reload.
  let response = await fetch(request);
  if (response.status === 404 && request.cache !== "reload") {
    response = await fetch(request, { cache: "reload" });
  }
  keepAsset(cache, request.url, response.clone()).catch(() => undefined);
  return response;
};

const keepLoaded = async (urls) => {
  const cache = await caches.open(ASSETS);
  for (const href of urls) {
    const url = new URL(href, self.location.origin);
    if (!isAsset(url) || (await cache.match(url.href))) continue;
    const response = await fetch(url.href).catch(() => null);
    if (response) await keepAsset(cache, url.href, response);
  }
};

// Goes up whenever the pages are deleted, so one still arriving isn't kept.
let pagesEpoch = 0;
const forgetPages = async () => {
  pagesEpoch += 1;
  await caches.delete(PAGES);
};

const pageKey = (url) => url.origin + url.pathname.replace(/\\/$/, "");
const filesOf = (html) => [...new Set(
  [...html.matchAll(/ (?:href|src)="([^"]+)"/g)]
    .map(([, href]) => new URL(href, self.location.origin))
    .filter(isAsset)
    .map((url) => url.href)
)];

// Keeps a page the server sent whole and with its cards.
const keepPage = async (url, response, html, epoch) => {
  const files = filesOf(html);
  const whole = html.endsWith("</html>") && html.includes('"listLibraryCards"') &&
    (!html.includes('"pending":true') || html.includes('id="screen"'));
  if (!whole || !files.some((href) => href.endsWith(".js"))) return;
  await keepLoaded(files);
  const token = html.indexOf(TOKEN_SCRIPT);
  if (token < 0) return;
  const end = html.indexOf("</script>", token) + "</script>".length;
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.set(KEPT_AT, String(Date.now()));
  const cache = await caches.open(PAGES);
  await inTurn(pageKey(url), async () => {
    if (epoch !== pagesEpoch) return;
    await cache.put(pageKey(url), new Response(html.slice(0, token) + html.slice(end), { headers }));
  });
  await trim(cache, PAGES_LIMIT);
};

// The page this browser kept, if it can open with no help from the network.
const keptPage = async (url) => {
  await writes.get(pageKey(url))?.catch(() => undefined);
  const page = await (await caches.open(PAGES)).match(pageKey(url));
  if (!page || !(Date.now() - Number(page.headers.get(KEPT_AT)) < PAGES_MAX_AGE)) return;
  const assets = await caches.open(ASSETS);
  const files = await Promise.all(
    filesOf(await page.clone().text()).map((href) => assets.match(href))
  );
  return files.every(Boolean) ? page : undefined;
};

// The server's page as text, kept for the next visit; no text is a redirect.
const freshPage = async (url, request, wait) => {
  const epoch = pagesEpoch;
  const response = await fetch(request);
  if (response.type === "opaqueredirect") {
    await forgetPages();
    return {};
  }
  if (!response.ok) throw new Error("page " + response.status);
  const html = await response.text();
  wait(keepPage(url, response, html, epoch).catch(() => undefined));
  return { html };
};
const pageRequest = (url) =>
  new Request(url.href, { credentials: "same-origin", headers: { accept: "text/html" }, redirect: "manual" });

// The server's answers to page loads that a kept page covered, by the tab.
const arriving = new Map();

const page = async (event, url) => {
  const wait = (work) => event.waitUntil(work);
  const reloads = event.request.isReloadNavigation || event.request.cache !== "default";
  const kept = await keptPage(url).catch(() => undefined);
  if (kept && !reloads) {
    const fresh = freshPage(url, event.request, wait);
    arriving.set(event.resultingClientId, fresh);
    wait(fresh.catch(() => undefined));
    return kept;
  }
  const epoch = pagesEpoch;
  try {
    const response = await fetch(event.request);
    if (response.type === "opaqueredirect") await forgetPages();
    else if (response.ok) {
      const copy = response.clone();
      wait(copy.text().then((html) => keepPage(url, copy, html, epoch)).catch(() => undefined));
    }
    return response;
  } catch (error) {
    if (kept) return kept;
    throw error;
  }
};

const answerFresh = async (event, url) => {
  const held = arriving.get(event.clientId);
  arriving.delete(event.clientId);
  const { html } = await (held ?? freshPage(url, pageRequest(url), (work) => event.waitUntil(work)));
  return html === undefined
    ? new Response(null, { status: ${PAGE_GONE_STATUS} })
    : new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
};

self.addEventListener("message", (event) => {
  const data = event.data;
  if (data?.type === ${JSON.stringify(FORGET_PAGES_MESSAGE)}) {
    event.waitUntil(forgetPages());
    return;
  }
  if (data?.type === ${JSON.stringify(KEEP_PAGE_MESSAGE)}) {
    const url = new URL(String(data.path), self.location.origin);
    if (url.origin === self.location.origin && PAGE_PATH.test(url.pathname)) {
      const work = [];
      event.waitUntil(
        freshPage(url, pageRequest(url), (keeping) => work.push(keeping))
          .then(() => Promise.all(work)).catch(() => undefined)
      );
    }
    return;
  }
  if (data?.type !== ASSETS_MESSAGE || !Array.isArray(data.urls)) return;
  // A page opened just as the worker activated is missed by the claim below,
  // and nothing would claim it again until its next load.
  // allSettled: a refused claim mustn't stop the files being kept.
  event.waitUntil(Promise.allSettled([
    self.clients.claim(),
    keepLoaded(data.urls.filter((url) => typeof url === "string")),
  ]));
});

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), prune()]));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method === "GET" && isAsset(url)) {
    event.respondWith(asset(event.request).catch(() => fetch(event.request)));
    return;
  }
  if (event.request.method === "GET" && url.origin === self.location.origin) {
    if (event.request.headers.has(${JSON.stringify(FRESH_PAGE_HEADER)})) {
      event.respondWith(answerFresh(event, url));
      return;
    }
    if (event.request.mode === "navigate") {
      if (SESSION_PATH.test(url.pathname)) event.waitUntil(forgetPages());
      else if (PAGE_PATH.test(url.pathname) && !url.search) event.respondWith(page(event, url));
      return;
    }
  }
  if (event.request.method !== "POST" || url.origin !== self.location.origin || url.pathname !== ${JSON.stringify(SHARE_ACTION_PATH)}) return;
  event.respondWith(share(event.request).catch(() =>
    library(new URLSearchParams({ [COMPOSE]: "1", ${JSON.stringify(SHARE_FILES_PARAM)}: ${JSON.stringify(SHARE_FILES_MISSING)} }))
  ));
});
`;

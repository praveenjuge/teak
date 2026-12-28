import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { FOCUS_COMPOSER_PARAM } from "../libraryViews";
import {
  APP_ASSETS_CACHE,
  APP_ASSETS_LIMIT,
  APP_ASSETS_MESSAGE,
} from "./appAssets";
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
 * The service worker's source, served at `/app/sw.js`. It has two jobs:
 *
 * - Shares: take a POST from the system share sheet to `/app/share`, keep
 *   its files in Cache Storage, and send the app to the library with the
 *   text in the URL.
 * - The app's code: files under `/app/assets` are fingerprinted and never
 *   change, so it answers them from its own cache first and keeps what the
 *   network sends; a page also posts the files it loaded before the worker
 *   ran (lib/pageServices.ts). Repeat visits then read the app's
 *   code from disk, which outlasts the browser's HTTP cache, and older
 *   files stay there for a tab still running the previous deploy.
 *
 * Pages themselves always come from the network; there is no offline page.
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

// Drops the oldest files once there are more than ASSETS_LIMIT.
const trim = async (cache) => {
  const keys = await cache.keys();
  for (const request of keys.slice(0, Math.max(0, keys.length - ASSETS_LIMIT))) {
    await cache.delete(request);
  }
};

const keepAsset = async (cache, request, response) => {
  if (!response.ok || response.type !== "basic") return;
  await cache.put(request, response);
  await trim(cache);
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
  keepAsset(cache, request, response.clone()).catch(() => undefined);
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

self.addEventListener("message", (event) => {
  const data = event.data;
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
  if (event.request.method !== "POST" || url.origin !== self.location.origin || url.pathname !== ${JSON.stringify(SHARE_ACTION_PATH)}) return;
  event.respondWith(share(event.request).catch(() =>
    library(new URLSearchParams({ [COMPOSE]: "1", ${JSON.stringify(SHARE_FILES_PARAM)}: ${JSON.stringify(SHARE_FILES_MISSING)} }))
  ));
});
`;

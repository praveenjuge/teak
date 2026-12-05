"use strict";
// Makes chosen app API functions fail, or answer something else, in one
// Playwright page (or context), by function name, on its
// `POST <apiOrigin>/app/<module>/<name>` requests:
//
//   const { injectFaults } = require("./app-api-faults.cjs");
//   await injectFaults(page, {
//     failQuery: (name) => name === "listTagSummary",       // read fails
//     rewriteQuery: (name, value) => (name === "x" ? null : undefined), // new value
//     failRequest: (name, args) => name === "permanentDeleteCard",
//     observe: (name, value) => {},                          // read results
//   });
//
// A failure answers 500 `{"code":"INTERNAL","error":"Server Error"}`, which
// the web app throws as a plain Error, as a Convex "Server Error" was; a
// failed write never reaches teak-api. Values are the app API's JSON (Convex's
// encoding). Only the browser's requests pass here: a page load's server
// render seeds its reads from the Worker, and the browser reads them again
// once the page mounts. Call it before the page's first navigation.
const CORS = { "Access-Control-Allow-Origin": "*" };

const isAppApi = (url) =>
  url.pathname.startsWith("/app/") || url.pathname.startsWith("/api/app/");

const nameOf = (url) => new URL(url).pathname.split("/").pop();

async function injectFaults(target, rules) {
  const log = [];
  await target.route(isAppApi, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.fallback();
      return;
    }
    const name = nameOf(request.url());
    let args = {};
    try {
      args = request.postDataJSON() ?? {};
    } catch {
      args = {};
    }
    if (rules.failQuery?.(name) || rules.failRequest?.(name, args)) {
      log.push(`failed ${name}`);
      await route.fulfill({
        status: 500,
        headers: CORS,
        json: { code: "INTERNAL", error: "Server Error" },
      });
      return;
    }
    if (!(rules.observe || rules.rewriteQuery)) {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const value = await response.json();
    rules.observe?.(name, value);
    const replacement = rules.rewriteQuery?.(name, value);
    await route.fulfill(
      replacement === undefined ? { response } : { response, json: replacement }
    );
  });
  return log;
}

module.exports = { injectFaults };

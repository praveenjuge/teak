"use strict";
// Makes chosen app API functions or `/v1` requests fail, or answer something
// else, in one Playwright page (or context). An app API call is named by its
// function (`POST <apiOrigin>/app/<module>/<name>` → `<name>`); a `/v1` call
// by its method and path, ids and all (`GET /v1/api-keys`,
// `DELETE /v1/cards/abc123`), and its args are its query and JSON body:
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
// the web app throws as a plain Error; a failed write never reaches
// the backend. Values are the app API's JSON (packages/api/src/appApi/wireValue.ts). Only the browser's requests pass here: a page load's server
// render seeds its reads from the Worker, and the browser reads them again
// once the page mounts. Call it before the page's first navigation.
const { Effect, Result } = require("effect");
const CORS = { "Access-Control-Allow-Origin": "*" };

const v1PathOf = (url) => {
  const at = url.pathname.indexOf("/v1/");
  const prefix = url.pathname.slice(0, at);
  return at !== -1 && (prefix === "" || prefix === "/api")
    ? url.pathname.slice(at)
    : null;
};

const isAppApi = (url) =>
  url.pathname.startsWith("/app/") ||
  url.pathname.startsWith("/api/app/") ||
  v1PathOf(url) !== null;

const requestOf = (request) => {
  const url = new URL(request.url());
  const v1Path = v1PathOf(url);
  const body = Result.getOrElse(
    Result.try(() => request.postDataJSON() ?? {}),
    () => ({})
  );
  if (v1Path === null) {
    return { name: url.pathname.split("/").pop(), args: body };
  }
  return {
    name: `${request.method()} ${v1Path}`,
    args: { ...Object.fromEntries(url.searchParams), ...body },
  };
};

function injectFaults(target, rules) {
  const log = [];
  const intercept = Effect.fnUntraced(function* (route) {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      yield* Effect.promise(() => route.fallback());
      return;
    }
    const { name, args } = requestOf(request);
    if (rules.failQuery?.(name) || rules.failRequest?.(name, args)) {
      log.push(`failed ${name}`);
      yield* Effect.promise(() =>
        route.fulfill({
          status: 500,
          headers: CORS,
          json: { code: "INTERNAL", error: "Server Error" },
        })
      );
      return;
    }
    if (!(rules.observe || rules.rewriteQuery)) {
      yield* Effect.promise(() => route.fallback());
      return;
    }
    const response = yield* Effect.promise(() => route.fetch());
    if (!response.ok()) {
      yield* Effect.promise(() => route.fulfill({ response }));
      return;
    }
    const value = yield* Effect.promise(() => response.json());
    rules.observe?.(name, value);
    const replacement = rules.rewriteQuery?.(name, value);
    yield* Effect.promise(() =>
      route.fulfill(
        replacement === undefined
          ? { response }
          : { response, json: replacement }
      )
    );
  });
  return Effect.runPromise(
    Effect.promise(() =>
      target.route(isAppApi, (route) => Effect.runPromise(intercept(route)))
    ).pipe(Effect.as(log))
  );
}

module.exports = { injectFaults };

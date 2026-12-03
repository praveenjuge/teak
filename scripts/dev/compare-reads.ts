#!/usr/bin/env bun
/**
 * Compares every read teak-api serves with what Convex answers, on the
 * local stack (`bun run dev --local --teak-api --detach`): signs in as the
 * stack's dev account, copies it into teak-api, then sends each app API
 * query and `/v1` GET to the local Convex backend and hands Convex's answer
 * to teak-api's shadow comparison (`POST /internal/shadow/reads`), the same
 * comparison the edge proxy runs in production.
 *
 *   bun scripts/dev/compare-reads.ts [--only <pattern>] [--json <path>]
 *
 * `--only` keeps the reads whose name (`cards:getCards`, `GET /v1/cards...`)
 * matches the regular expression. Exits 1 when any read differs or fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  appApiPath,
} from "@teak/convex/shared/appApiContract";
import { EMULATOR_API_KEY, EMULATOR_CLIENT_ID } from "./local-stack/config.ts";
import { LOCAL_ADMIN_TOKEN } from "./teak-api.ts";

const ROOT = join(import.meta.dir, "../..");

interface StackState {
  account?: { email: string; password: string };
  local?: boolean;
  ports: { convexSite: number };
  urls: { emulatorOrigin: string; teakApiOrigin?: string };
}

const stack = JSON.parse(
  readFileSync(join(ROOT, ".agents/.state/stack.json"), "utf8")
) as StackState;
if (!(stack.local && stack.account && stack.urls.teakApiOrigin)) {
  throw new Error(
    "Start the local stack with teak-api first: bun run dev --local --teak-api --detach"
  );
}
const convexSite = `http://127.0.0.1:${stack.ports.convexSite}`;
const teakApi = stack.urls.teakApiOrigin;

const sessionToken = async () => {
  const response = await fetch(
    new URL("/user_management/authenticate", stack.urls.emulatorOrigin),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: EMULATOR_CLIENT_ID,
        client_secret: EMULATOR_API_KEY,
        email: stack.account?.email,
        grant_type: "password",
        password: stack.account?.password,
      }),
    }
  );
  return ((await response.json()) as { access_token: string }).access_token;
};

const token = await sessionToken();
const bearer = (credential: string) => ({
  Authorization: `Bearer ${credential}`,
});

const app = async (name: AppApiFunctionName, args: unknown = {}) => {
  const response = await fetch(`${convexSite}${appApiPath(name)}`, {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: await response.text() };
};

const json = <T>(answer: { body: string }) => JSON.parse(answer.body) as T;

// The account: its Teak user ID, an API key for /v1, and some of its rows.
const apiKey = json<{ key: string }>(
  await app("apiKeys:createUserApiKey", { name: "compare-reads" })
).key;
const me = await fetch(`${convexSite}/v1/me`, { headers: bearer(apiKey) });
const teakUserId = ((await me.json()) as { data: { id: string } }).data.id;
const cards = json<{ _id: string; content: string; type: string }[]>(
  await app("cards:getCards", { limit: 50 })
);
const folders = json<{ _id: string }[]>(await app("folders:listFolders"));
const card = cards[0];
if (!card) {
  throw new Error("The dev account has no cards; it is seeded on start");
}
const words = cards
  .flatMap((entry) => entry.content.split(/\W+/u))
  .filter((word) => word.length > 4)
  .slice(0, 3);

const copy = await fetch(`${teakApi}/internal/accounts/${teakUserId}/copy`, {
  method: "POST",
  headers: bearer(LOCAL_ADMIN_TOKEN),
});
const copyReport = (await copy.json()) as { ok: boolean; tables: unknown[] };
console.log(
  `Copied ${teakUserId} into teak-api: ${copyReport.ok ? "every table equal" : "TABLES DIFFER"} (${copyReport.tables.length} tables)`
);

// Each read, with arguments that reach real rows. Queries not named here run
// with no arguments.
const page = (numItems = 20) => ({ numItems, cursor: null });
type AppCases = Partial<Record<AppApiFunctionName, unknown[]>>;

// Cases per domain of src/reads; a query named in none runs with `{}`.
// cases: search (src/reads/search)
const SEARCH_CASES: AppCases = {};
// cases: library, account, jobs (src/reads/library, account, jobs)
const LIBRARY_CASES: AppCases = {};
// cases: /v1 cards (src/reads/v1)
const V1_CARD_CASES: string[] = [];
// cases: /v1 library and account
const V1_LIBRARY_CASES: string[] = [];

const BASE_ARGS: AppCases = {
  "cards:getCards": [
    {},
    { limit: 5 },
    { favoritesOnly: true },
    { type: card.type },
  ],
  "cards:getCard": [{ id: card._id }],
  "cards:getCardByUrlId": [{ id: card._id }, { id: "not-a-card" }],
  "cards:getCardBacklinks": [{ cardId: card._id }],
  "cards:getCardLinkTargets": [
    { cardIds: cards.slice(0, 5).map((c) => c._id) },
  ],
  "cards:getFileDownloadUrl": [{ cardId: card._id }],
  "cards:findDuplicateCard": [{ url: "https://example.com" }],
  "cards:searchCards": [
    {},
    ...words.map((searchQuery) => ({ searchQuery })),
    { searchQuery: words.join(" ") },
  ],
  "cards:searchCardsPaginated": [
    { paginationOpts: page() },
    { paginationOpts: page(5) },
    ...words.map((searchQuery) => ({ searchQuery, paginationOpts: page() })),
    { favoritesOnly: true, paginationOpts: page() },
    { showTrashOnly: true, paginationOpts: page() },
    { showArchivedOnly: true, paginationOpts: page() },
    { types: [card.type], paginationOpts: page() },
    { sort: "oldest", paginationOpts: page() },
    { searchQuery: words[0], mode: "keyword", paginationOpts: page() },
    ...folders.slice(0, 1).map((folder) => ({
      folderId: folder._id,
      paginationOpts: page(),
    })),
  ],
  "cards:searchMobileCardSummariesPaginated": [
    { paginationOpts: page() },
    ...words.map((searchQuery) => ({ searchQuery, paginationOpts: page() })),
  ],
  "cards:searchCardLinkSuggestions": words.map((query) => ({ query })),
  "cards:similarAnchorSummary": [{ cardId: card._id }],
  "cards:viewHasHiddenCards": [{}, { view: "trash" }],
  "folders:getFolder": folders
    .slice(0, 2)
    .map((folder) => ({ folderId: folder._id })),
  "folders:previewFolderRule": [],
  "folders:getFolderRuleRun": [],
  "highlight/highlights:listForCard": cards
    .slice(0, 3)
    .map((c) => ({ cardId: c._id })),
  "card/linkCheck:getLinkCheck": [{ cardId: card._id }],
  "workosConsents:listConnections": [{ paginationOpts: page() }],
  "card/pasteLinks:getLinkPaste": [],
  "tags:getTagOperation": [],
  "dataImport:getImportFailureSamples": [],
};

const APP_ARGS: AppCases = {
  ...BASE_ARGS,
  ...SEARCH_CASES,
  ...LIBRARY_CASES,
};

const BASE_V1_READS = [
  "/v1/me",
  "/v1/cards",
  "/v1/cards?limit=5",
  "/v1/cards?favorited=true",
  "/v1/cards?trashed=true",
  ...words.map((word) => `/v1/cards?q=${encodeURIComponent(word)}`),
  `/v1/cards?type=${card.type}`,
  "/v1/cards/changes?since=0",
  "/v1/cards/duplicate?url=https%3A%2F%2Fexample.com",
  `/v1/cards/${card._id}`,
  `/v1/cards/${card._id}/content`,
  `/v1/cards/${card._id}/highlights`,
  "/v1/tags",
  "/v1/folders",
  ...folders.slice(0, 2).map((folder) => `/v1/folders/${folder._id}`),
  "/v1/exports/latest",
];

const V1_READS = [...BASE_V1_READS, ...V1_CARD_CASES, ...V1_LIBRARY_CASES];

interface Result {
  comparison?: { differences: unknown[]; match: boolean };
  outcome: string;
  reason?: string;
  route: string;
}

const shadow = async (input: Record<string, unknown>) => {
  const response = await fetch(`${teakApi}/internal/shadow/reads`, {
    method: "POST",
    headers: {
      ...bearer(LOCAL_ADMIN_TOKEN),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ teakUserId, at: Date.now(), ...input }),
  });
  if (!response.ok) {
    return { outcome: "error", route: "?", reason: await response.text() };
  }
  return (await response.json()) as Result;
};

const onlyAt = process.argv.indexOf("--only");
const only = onlyAt > 0 ? new RegExp(process.argv[onlyAt + 1] ?? "") : null;
const wanted = (name: string) => !only || only.test(name);

const results: (Result & { request: string })[] = [];

for (const [name, kind] of Object.entries(APP_API_FUNCTIONS) as [
  AppApiFunctionName,
  string,
][]) {
  if (kind !== "query" || !wanted(name)) {
    continue;
  }
  for (const args of APP_ARGS[name] ?? [{}]) {
    const body = JSON.stringify(args);
    const convex = await app(name, args);
    results.push({
      request: `${name} ${body}`,
      ...(await shadow({
        authorization: `Bearer ${token}`,
        body,
        convex,
        method: "POST",
        path: appApiPath(name),
        search: "",
      })),
    });
  }
}

for (const target of V1_READS.filter((path) => wanted(`GET ${path}`))) {
  const url = new URL(target, convexSite);
  const response = await fetch(url, { headers: bearer(apiKey) });
  results.push({
    request: `GET ${target}`,
    ...(await shadow({
      authorization: `Bearer ${apiKey}`,
      body: null,
      convex: { status: response.status, body: await response.text() },
      method: "GET",
      path: url.pathname,
      search: url.search,
    })),
  });
}

const counts: Record<string, number> = {};
for (const result of results) {
  counts[result.outcome] = (counts[result.outcome] ?? 0) + 1;
}
for (const result of results) {
  if (result.outcome !== "match") {
    console.log(`\n${result.outcome.toUpperCase()} ${result.request}`);
    console.log(
      JSON.stringify(
        result.comparison?.differences ?? result.reason,
        null,
        1
      ).slice(0, 1500)
    );
  }
}
console.log(`\n${results.length} reads:`, counts);

const jsonAt = process.argv.indexOf("--json");
if (jsonAt > 0 && process.argv[jsonAt + 1]) {
  writeFileSync(
    process.argv[jsonAt + 1] as string,
    `${JSON.stringify({ teakUserId, copyOk: copyReport.ok, counts, results }, null, 2)}\n`
  );
}
process.exit(results.every((result) => result.outcome === "match") ? 0 : 1);

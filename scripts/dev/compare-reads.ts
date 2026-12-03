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
 * contains any of its `|`-separated parts, such as `cards:search|GET /v1/me`.
 * Exits 1 when any read differs, fails or compares against a copy that is
 * behind, or when no read matched (a `--only` that names nothing); reads it
 * skips (Convex's cursors, reads served in a later phase) don't fail it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  appApiPath,
} from "@teak/convex/shared/appApiContract";
import { isLocalDevelopmentUrl } from "@teak/convex/shared/localHosts";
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
/** An origin from the stack's state, refused unless it is on this machine. */
const localOrigin = (value: string | undefined, what: string): string => {
  if (!(value && isLocalDevelopmentUrl(value))) {
    throw new Error(`${what} isn't on this machine (${value ?? "unset"})`);
  }
  return new URL(value).origin;
};
const convexSite = localOrigin(
  `http://127.0.0.1:${stack.ports.convexSite}`,
  "The local Convex backend"
);
const teakApi = localOrigin(stack.urls.teakApiOrigin, "teak-api");
const emulator = localOrigin(stack.urls.emulatorOrigin, "The WorkOS emulator");

const sessionToken = async () => {
  const url = new URL("/user_management/authenticate", emulator);
  // Every origin is this machine's local stack (localOrigin).
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: EMULATOR_CLIENT_ID,
      client_secret: EMULATOR_API_KEY,
      email: stack.account?.email,
      grant_type: "password",
      password: stack.account?.password,
    }),
  });
  return ((await response.json()) as { access_token: string }).access_token;
};

const token = await sessionToken();
const bearer = (credential: string) => ({
  Authorization: `Bearer ${credential}`,
});

const app = async (name: AppApiFunctionName, args: unknown = {}) => {
  // Every origin is this machine's local stack (localOrigin).
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(`${convexSite}${appApiPath(name)}`, {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return { status: response.status, body: await response.text() };
};

const json = <T>(answer: { body: string }) => JSON.parse(answer.body) as T;

// The account: its Teak user ID, an API key for /v1, and some of its rows.
const { id: apiKeyId, key: apiKey } = json<{ id: string; key: string }>(
  await app("apiKeys:createUserApiKey", { name: "compare-reads" })
);
// Revoked however the run ends, a failure included: the account may hold
// only so many keys, and each run leaves none behind.
await using _apiKey = {
  [Symbol.asyncDispose]: async () => {
    await app("apiKeys:revokeUserApiKey", { keyId: apiKeyId });
  },
};
// Every origin is this machine's local stack (localOrigin).
// nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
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

// Every origin is this machine's local stack (localOrigin).
// nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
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
const SEARCH_CASES: AppCases = (() => {
  interface Seeded {
    _id: string;
    tags?: string[];
    type: string;
    url?: string;
    urlHost?: string;
  }
  const seeded = cards as Seeded[];
  const ofType = (type: string) => seeded.find((entry) => entry.type === type);
  const tagged = seeded.flatMap((entry) => entry.tags ?? [])[0] ?? "design";
  const host = seeded.find((entry) => entry.urlHost)?.urlHost ?? "github.com";
  const linkUrl = seeded.find((entry) => entry.url)?.url ?? "";
  const fileCards = ["document", "image", "audio", "video"].flatMap((type) => {
    const found = ofType(type);
    return found ? [found._id] : [];
  });
  const textCard = ofType("text") ?? card;
  const word = words[0] ?? "design";
  const lists = (extra: Record<string, unknown>) => [
    { ...extra, paginationOpts: page() },
    { ...extra, sort: "oldest", paginationOpts: page(7) },
    { ...extra, sort: "shuffle", shuffleSeed: 7, paginationOpts: page() },
  ];
  const paginated = [
    ...lists({ tag: tagged }),
    ...lists({ searchQuery: `#${tagged}` }),
    ...lists({ searchQuery: `site:${host}` }),
    ...lists({ searchQuery: "is:fav" }),
    ...lists({ searchQuery: "type:palette OR type:quote" }),
    ...lists({ hueFilters: ["blue"] }),
    ...lists({ favoritesOnly: true }),
    ...lists({ showArchivedOnly: true }),
    ...lists({ showTrashOnly: true }),
    ...lists({ types: ["link", "text"] }),
    ...folders.flatMap((folder) => lists({ folderId: folder._id })),
    ...folders.slice(0, 3).map((folder) => ({
      folderId: folder._id,
      favoritesOnly: true,
      paginationOpts: page(),
    })),
    { searchQuery: "favorites", paginationOpts: page() },
    { searchQuery: "trash", sort: "shuffle", paginationOpts: page() },
    { searchQuery: "archive", paginationOpts: page() },
    { searchQuery: word, sort: "oldest", paginationOpts: page(2) },
    { searchQuery: word, sort: "relevance", paginationOpts: page() },
    { searchQuery: word, sort: "shuffle", paginationOpts: page() },
    { searchQuery: word, mode: "semantic", paginationOpts: page() },
    { searchQuery: `${word} -${words[1] ?? "x"}`, paginationOpts: page() },
    { searchQuery: `"${word}"`, paginationOpts: page() },
    { searchQuery: "design inspiration", paginationOpts: page() },
    { searchQuery: "tom", paginationOpts: page() },
    {
      searchQuery: "search cheat",
      types: ["document"],
      paginationOpts: page(),
    },
    { searchQuery: "teak", types: ["link", "text"], paginationOpts: page() },
    { searchQuery: `${word} #${tagged}`, paginationOpts: page() },
    { searchQuery: `${word} site:${host}`, paginationOpts: page() },
    { searchQuery: "text:teak", paginationOpts: page() },
    { searchQuery: `like:${card._id}`, paginationOpts: page() },
    { searchQuery: "mood:calm", paginationOpts: page() },
    { searchQuery: "folder:nothing-here", paginationOpts: page() },
    { searchQuery: "price:<20", paginationOpts: page() },
    { searchQuery: "is:pinned", paginationOpts: page() },
    { searchQuery: "zzqx", paginationOpts: page() },
    { searchQuery: "#secret", paginationOpts: page() },
    { searchQuery: word, favoritesOnly: true, paginationOpts: page() },
    { searchQuery: word, showTrashOnly: true, paginationOpts: page() },
    {
      createdAtRange: { start: 0, end: Date.now() },
      paginationOpts: page(),
    },
    {
      searchQuery: word,
      createdAtRange: { start: 0, end: Date.now() },
      paginationOpts: page(),
    },
    { excludePinned: true, paginationOpts: page() },
    { hexFilters: ["#zz"], paginationOpts: page() },
    { createdAtRange: { start: 5, end: 1 }, paginationOpts: page() },
  ];
  return {
    "cards:searchCards": [
      { limit: 5 },
      { searchQuery: "favourites" },
      { searchQuery: "trash", sort: "oldest" },
      { searchQuery: word, sort: "oldest", limit: 3 },
      { searchQuery: "teak", types: ["link"] },
      { searchQuery: "design", favoritesOnly: true },
      { hueFilters: ["blue"] },
      { styleFilters: ["minimal"] },
      { showArchivedOnly: true },
      { showTrashOnly: true },
      { types: ["palette", "quote"], sort: "oldest" },
      { createdAtRange: { start: 0, end: Date.now() } },
    ],
    "cards:searchCardsPaginated": paginated,
    "cards:searchMobileCardSummariesPaginated": [
      ...lists({ tag: tagged }),
      ...lists({ types: ["image", "video", "audio", "document"] }),
      { searchQuery: "teak", paginationOpts: page() },
      { searchQuery: `site:${host}`, paginationOpts: page() },
    ],
    "cards:searchCardLinkSuggestions": [
      { query: "" },
      { query: word },
      { query: "Meet" },
      { query: "#secret teak" },
      { query: "teak", excludeCardId: textCard._id },
    ],
    "cards:getCardLinkTargets": [
      { cardIds: [...seeded.map((entry) => entry._id), "missing-card"] },
      { cardIds: [card._id, card._id, folders[0]?._id ?? "x"] },
    ],
    "cards:getCardBacklinks": seeded.slice(0, 8).map((entry) => ({
      cardId: entry._id,
    })),
    "cards:similarAnchorSummary": [
      ...fileCards.map((cardId) => ({ cardId })),
      { cardId: textCard._id },
      { cardId: "not-a-card" },
    ],
    "cards:listTopSites": [{}, { limit: 2 }, { limit: 0 }, { limit: 100 }],
    "cards:trashCount": [{}],
    "cards:findDuplicateCard": [
      { url: linkUrl },
      { url: `${linkUrl}/` },
      { url: "not a url" },
    ],
    "cards:getFileDownloadUrl": [
      ...fileCards.map((cardId) => ({ cardId })),
      { cardId: textCard._id },
    ],
  };
})();
// cases: library, account, jobs (src/reads/library, account, jobs)
// Rows these reads need that a fresh account lacks are made here, on the
// local stack only, and the account copied again so teak-api holds them.
const library = await (async () => {
  interface Listed {
    _id: string;
    tags?: string[];
    type: string;
    url?: string;
  }
  const listed = cards as Listed[];
  // A folder with rules starts a rule run.
  let rulesFolder = json<{ _id: string; ruleRunId?: string }[]>(
    await app("folders:listFolders")
  ).find((folder) => folder.ruleRunId);
  if (!rulesFolder) {
    rulesFolder = json<{ _id: string; ruleRunId?: string }>(
      await app("folders:createFolder", {
        name: "Compare reads rules",
        autoFileQuery: words[0] ?? "teak",
        autoTags: ["compare-reads"],
      })
    );
  }
  // A tag operation: a tag renamed to its own key in capitals.
  const tag = listed.flatMap((entry) => entry.tags ?? [])[0];
  let operation = json<{ _id: string } | null>(
    await app("tags:getLatestTagOperation")
  );
  if (!operation && tag) {
    operation = json<{ _id: string }>(
      await app("tags:startTagOperation", {
        kind: "rename",
        from: tag,
        to: tag.toUpperCase(),
      })
    );
  }
  // A paste of a link the account has saved, which saves it again.
  const link = listed.find((entry) => entry.type === "link" && entry.url);
  const paste = link
    ? json<{ jobId?: string }>(
        await app("card/pasteLinks:startLinkPaste", { urls: [link.url] })
      )
    : {};
  // An export, finished before the copy so its state holds still.
  type Latest = { job: { id: string; status: string } | null } | null;
  if (!json<Latest>(await app("dataExport:getLatestExport"))?.job) {
    await app("dataExport:startExport");
  }
  for (let wait = 0; wait < 60; wait += 1) {
    const status = json<Latest>(await app("dataExport:getLatestExport"))?.job
      ?.status;
    if (!(status === "pending" || status === "running")) {
      break;
    }
    await Bun.sleep(1000);
  }
  await Bun.sleep(3000);
  const importJob = json<{ id: string } | null>(
    await app("dataImport:getLatestImport")
  );
  // Every origin is this machine's local stack (localOrigin).
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  await fetch(`${teakApi}/internal/accounts/${teakUserId}/copy`, {
    method: "POST",
    headers: bearer(LOCAL_ADMIN_TOKEN),
  });
  return {
    folderId: rulesFolder._id,
    ruleRunId: rulesFolder.ruleRunId,
    operationId: operation?._id,
    pasteId: paste.jobId,
    importId: importJob?.id,
    highlighted: listed.slice(0, 8).map((entry) => entry._id),
  };
})();
const LIBRARY_CASES: AppCases = {
  "folders:getFolder": [
    { folderId: library.folderId },
    ...folders.map((folder) => ({ folderId: folder._id })),
    { folderId: "not-a-folder" },
  ],
  "folders:getFolderRuleRun": library.ruleRunId
    ? [{ folderId: library.folderId, runId: library.ruleRunId }]
    : [],
  "folders:previewFolderRule": [
    { query: "" },
    { query: words[0] ?? "teak" },
    { query: "type:link" },
    { query: "is:fav" },
    { query: "trash" },
    { query: "like:something" },
    { query: "folder:nowhere" },
    { query: `${words[1] ?? "teak"} OR type:image` },
    { query: "tag:compare-reads -type:text" },
  ],
  "tags:getTagOperation": [
    ...(library.operationId ? [{ operationId: library.operationId }] : []),
    { operationId: "not-an-operation" },
  ],
  "highlight/highlights:listForCard": library.highlighted.map((cardId) => ({
    cardId,
  })),
  "card/linkCheck:getLinkCheck": cards
    .slice(0, 5)
    .map((entry) => ({ cardId: entry._id })),
  "card/pasteLinks:getLinkPaste": library.pasteId
    ? [{ jobId: library.pasteId }]
    : [],
  "dataImport:getImportFailureSamples": library.importId
    ? [{ jobId: library.importId }]
    : [],
  "workosConsents:listConnections": [
    { paginationOpts: page() },
    { paginationOpts: page(1) },
    { paginationOpts: page(0) },
  ],
};
// cases: /v1 cards (src/reads/v1)
const V1_CARD_CASES: string[] = (() => {
  interface SeededCard {
    _id: string;
    content: string;
    isFavorited?: boolean;
    tags?: string[];
    type: string;
    url?: string;
    urlHost?: string;
  }
  const seeded = cards as SeededCard[];
  const q = (value: string) => encodeURIComponent(value);
  const tag = seeded.flatMap((entry) => entry.tags ?? [])[0];
  const link = seeded.find((entry) => entry.type === "link" && entry.url);
  const text = seeded.find((entry) => entry.type === "text");
  const word = words[0] ?? "teak";
  const others = seeded.slice(1, 4);
  return [
    // Listings and their filters.
    "/v1/cards?limit=3",
    "/v1/cards?limit=500",
    "/v1/cards?sort=oldest",
    "/v1/cards?sort=oldest&limit=4",
    "/v1/cards?sort=newest&limit=1",
    "/v1/cards?archived=include",
    "/v1/cards?archived=only",
    "/v1/cards?archived=exclude",
    "/v1/cards?favorited=false",
    "/v1/cards?pinned=true",
    "/v1/cards?pinned=false",
    "/v1/cards?trashed=false",
    `/v1/cards?type=${card.type}&type=link`,
    "/v1/cards?type=link&favorited=true",
    "/v1/cards?type=image",
    "/v1/cards?createdAfter=0&createdBefore=99999999999999",
    `/v1/cards?createdAfter=${Date.now() - 86_400_000}`,
    "/v1/cards?createdBefore=1",
    "/v1/cards?include=content,metadata,processing",
    "/v1/cards?include=content&limit=5",
    "/v1/cards?hue=blue",
    "/v1/cards?style=minimal",
    "/v1/cards?hex=%23ffffff",
    "/v1/cards?sort=shuffle&shuffleSeed=42",
    "/v1/cards?sort=shuffle&shuffleSeed=7&limit=5",
    "/v1/cards?sort=shuffle&shuffleSeed=8&archived=include&limit=40",
    "/v1/cards?sort=shuffle&shuffleSeed=9&type=link",
    ...folders.slice(0, 2).map((folder) => `/v1/cards?folder=${folder._id}`),
    ...folders
      .slice(0, 1)
      .map((folder) => `/v1/cards?folder=${folder._id}&sort=oldest&limit=2`),
    ...(tag
      ? [
          `/v1/cards?tag=${q(tag)}`,
          `/v1/cards?tag=${q(tag)}&sort=oldest&limit=1`,
          `/v1/cards?tag=${q(tag)}&sort=shuffle&shuffleSeed=5`,
          `/v1/cards?q=${q(`tag:${tag}`)}`,
        ]
      : []),
    // Search: keyword, by meaning, qualifiers, best match.
    `/v1/cards?q=${q(word)}&mode=keyword`,
    `/v1/cards?q=${q(word)}&mode=semantic`,
    `/v1/cards?q=${q(word)}&mode=hybrid`,
    `/v1/cards?q=${q(words.join(" "))}`,
    `/v1/cards?q=${q(word.slice(0, 3))}`,
    `/v1/cards?q=${q(word)}&sort=oldest&limit=2`,
    `/v1/cards?q=${q(word)}&sort=relevance`,
    `/v1/cards?q=${q(word)}&sort=shuffle&shuffleSeed=3`,
    `/v1/cards?q=${q(word)}&type=${card.type}`,
    `/v1/cards?q=${q(`"${word}"`)}`,
    `/v1/cards?q=${q(`-${word}`)}`,
    "/v1/cards?q=is%3Afav",
    "/v1/cards?q=is%3Apinned",
    "/v1/cards?q=type%3Alink",
    "/v1/cards?q=is%3Aarchived",
    "/v1/cards?q=is%3Adone%20is%3Atodo",
    ...(link?.urlHost ? [`/v1/cards?q=${q(`site:${link.urlHost}`)}`] : []),
    "/v1/cards?q=folder%3Anowhere",
    "/v1/cards?q=zzqqxxnothing",
    `/v1/cards?q=${q(word)}&trashed=true`,
    `/v1/cards?similarTo=${card._id}`,
    `/v1/cards?similarTo=${card._id}&q=${q(word)}`,
    // Refusals.
    "/v1/cards?include=bogus",
    "/v1/cards?limit=0",
    "/v1/cards?limit=abc",
    "/v1/cards?sort=bogus",
    "/v1/cards?sort=shuffle",
    "/v1/cards?mode=bogus",
    "/v1/cards?trashed=maybe",
    "/v1/cards?archived=bogus",
    "/v1/cards?type=bogus",
    "/v1/cards?createdAfter=soon",
    "/v1/cards?createdAfter=10&createdBefore=5",
    "/v1/cards?favorited=yes",
    "/v1/cards?pinned=1",
    "/v1/cards?hue=plaid",
    "/v1/cards?style=plaid",
    "/v1/cards?hex=nothex",
    "/v1/cards?similarTo=a%20b",
    "/v1/cards?folder=not-a-folder",
    // Changes, duplicates, one card and its text.
    "/v1/cards/changes?since=0&limit=5",
    "/v1/cards/changes?since=0&limit=100",
    `/v1/cards/changes?since=${Date.now() + 86_400_000}`,
    "/v1/cards/changes?since=later",
    "/v1/cards/changes",
    "/v1/cards/changes?since=0&limit=0",
    ...(link?.url ? [`/v1/cards/duplicate?url=${q(link.url)}`] : []),
    "/v1/cards/duplicate?url=ftp%3A%2F%2Fexample.com",
    "/v1/cards/duplicate",
    ...others.map((entry) => `/v1/cards/${entry._id}`),
    ...others.map((entry) => `/v1/cards/${entry._id}/content`),
    "/v1/cards/not-a-card",
    "/v1/cards/not-a-card/content",
    ...(text
      ? [
          `/v1/cards/${text._id}/content?kind=content`,
          `/v1/cards/${text._id}/content?kind=document`,
        ]
      : []),
    `/v1/cards/${card._id}/content?kind=bogus`,
  ];
})();
// cases: /v1 library and account
const V1_LIBRARY_CASES: string[] = [
  `/v1/folders/${library.folderId}`,
  "/v1/folders/not-a-folder",
  ...(library.ruleRunId
    ? [
        `/v1/folders/${library.folderId}/rule-runs/${library.ruleRunId}`,
        `/v1/folders/${library.folderId}/rule-runs/not-a-run`,
      ]
    : []),
  ...(library.operationId
    ? [`/v1/tags/operations/${library.operationId}`]
    : []),
  "/v1/tags/operations/not-an-operation",
  ...library.highlighted.map((cardId) => `/v1/cards/${cardId}/highlights`),
  "/v1/cards/not-a-card/highlights",
];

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
  // Every origin is this machine's local stack (localOrigin).
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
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
const only =
  onlyAt > 0
    ? (process.argv[onlyAt + 1] ?? "").split("|").filter(Boolean)
    : null;
const wanted = (name: string) =>
  !only || only.some((part) => name.includes(part));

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
  // Every origin is this machine's local stack (localOrigin).
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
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
const failed = results.some(
  ({ outcome }) => outcome !== "match" && outcome !== "skipped"
);
// Not process.exit: the API key is revoked as the module ends.
process.exitCode = failed || !counts.match ? 1 : 0;

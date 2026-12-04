#!/usr/bin/env bun
/**
 * Runs the same card writes on Convex and teak-api and compares the state
 * they leave, on the local stack with teak-api
 * (`bun run --cwd packages/tests e2e:stack --teak-api`):
 *
 * 1. Makes a new account (WorkOS emulator, Convex bootstrap), gives it two
 *    folders (one with an auto-tag rule) and a few cards, and lets Convex
 *    finish processing them.
 * 2. Stops the stack's Core Worker, so the cards the scenario saves stay
 *    unprocessed on Convex too: teak-api starts card processing only from
 *    phase 13, and AI tags would otherwise differ on purpose.
 * 3. Copies the account into teak-api (`/internal/accounts/<id>/copy`), so
 *    both start equal.
 * 4. Sends every step of one scenario (app API mutations and `/v1` writes:
 *    cards, folders and rule runs, tags, highlights, settings and API keys,
 *    with the account's session token and API key) to both backends, and
 *    compares each answer's status and error code.
 * 5. Waits for Convex's scheduled follow-ups (tag sync, card links, the tag
 *    summary's 15 s rebuild, Empty Trash's pages, a deleted folder's cleanup)
 *    to settle, then reads every copied table, in the vault and D1, from
 *    both: Convex through the copy's signed reader, teak-api through
 *    `/internal/accounts/<id>/documents/<table>`.
 * 6. Compares each table by count and SHA-256 of its normalized documents:
 *    IDs of rows each side made on its own are left out (a card's maps to the
 *    other side's), times become their presence, shuffle keys and per-card
 *    shard spreads are compared as totals, and the fields card processing
 *    owns are set aside (they wait for phase 13).
 *
 *   bun scripts/dev/compare-writes.ts [--json <path>] [--keep-core-worker]
 *
 * Exits 1 when an answer or a table differs. The Core Worker stays stopped:
 * restart the stack afterwards.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { internal } from "@teak/convex/_generated/api";
import { COPIED_TABLES } from "@teak/convex/accountCopy";
import {
  type AppApiFunctionName,
  appApiPath,
} from "@teak/convex/shared/appApiContract";
import { isLocalDevelopmentUrl } from "@teak/convex/shared/localHosts";
import { signWorkflowRpcRequest } from "@teak/files-protocol";
import { getFunctionName } from "convex/server";
import { waitForTeakAccount } from "../lib/teak-account.ts";
import { EMULATOR_API_KEY, EMULATOR_CLIENT_ID } from "./local-stack/config.ts";
import { e2eWorkflowRpcSecret } from "./local-stack/coreWorker.ts";
import { LOCAL_ADMIN_TOKEN } from "./teak-api.ts";

const ROOT = join(import.meta.dir, "../..");
const args = process.argv.slice(2);
const jsonPath = args.includes("--json")
  ? args[args.indexOf("--json") + 1]
  : undefined;

interface StackState {
  backend?: string;
  groups: number[];
  ports: { convexSite: number };
  urls: { convexUrl: string; emulatorOrigin: string; teakApiOrigin?: string };
}

const stack = JSON.parse(
  readFileSync(join(ROOT, ".agents/.state/stack.json"), "utf8")
) as StackState;
if (!(stack.backend === "teak-api" && stack.urls.teakApiOrigin)) {
  throw new Error(
    "Start the local stack with teak-api first: bun run --cwd packages/tests e2e:stack --teak-api"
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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Every fetch below goes to this machine's local stack (localOrigin).
const call = async (url: string, init: RequestInit = {}) => {
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(url, init);
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as unknown) : null,
  };
};

// 1. The account.
const email = `compare-writes-${Date.now()}@example.org`;
const password = "teak-compare-Password-1!";
await call(`${emulator}/user_management/users`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${EMULATOR_API_KEY}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    email,
    email_verified: true,
    first_name: "Compare",
    last_name: "Writes",
    password,
  }),
});
const signedIn = await call(`${emulator}/user_management/authenticate`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_id: EMULATOR_CLIENT_ID,
    client_secret: EMULATOR_API_KEY,
    email,
    grant_type: "password",
    password,
  }),
});
const token = (signedIn.body as { access_token: string }).access_token;
const { teakUserId } = await waitForTeakAccount({
  accessToken: token,
  convexUrl: stack.urls.convexUrl,
});

interface Backend {
  /** The IDs of cards this backend made in the scenario, by name. */
  ids: Map<string, string>;
  name: "convex" | "teak-api";
  origin: string;
}
const convex: Backend = { name: "convex", origin: convexSite, ids: new Map() };
const teak: Backend = { name: "teak-api", origin: teakApi, ids: new Map() };

const app = (backend: Backend, name: AppApiFunctionName, body: unknown = {}) =>
  call(`${backend.origin}${appApiPath(name)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

const { key: apiKey } = (
  await app(convex, "apiKeys:createUserApiKey", {
    name: "compare-writes",
  })
).body as { key: string };

const v1 = (
  backend: Backend,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) =>
  call(`${backend.origin}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

// Setup on Convex alone: folders and cards that every scenario step can reach
// by the same ID on both sides once the account is copied.
const folder = async (args: Record<string, unknown>) =>
  ((await app(convex, "folders:createFolder", args)).body as { _id: string })
    ._id;
const readingFolder = await folder({ name: "Reading" });
const rulesFolder = await folder({ name: "Rules", autoTags: ["auto"] });
const setupCard = async (content: string, tags?: string[]) =>
  (await app(convex, "cards:createCard", { content, tags })).body as string;
const setupNote = await setupCard("Setup note about lemons", [
  "Setup",
  "shared",
]);
const setupLink = await setupCard("https://example.com/setup-link");
const setupQuote = await setupCard("“Stay curious.”");

/** Waits until Convex's cards have no stage still pending or running. */
const settleProcessing = async () => {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const page = (await v1(convex, "GET", "/v1/cards?limit=100")).body as {
      items: { processingStatus?: Record<string, { status: string }> }[];
    };
    const busy = page.items.filter((card) =>
      Object.values(card.processingStatus ?? {}).some(
        (stage) => stage.status === "in_progress"
      )
    );
    if (busy.length === 0) {
      return;
    }
    await sleep(3000);
  }
};
await settleProcessing();
await sleep(35_000); // Embedding and the tag summary settle too.

// 2. No card processing from here on.
const coreWorkerGroup = stack.groups[1];
if (!args.includes("--keep-core-worker") && coreWorkerGroup) {
  try {
    process.kill(-coreWorkerGroup, "SIGTERM");
    console.log("Stopped the stack's Core Worker: no card processing now");
  } catch {
    console.log("The Core Worker was already stopped");
  }
}

// 3. Both backends start equal.
const copied = await call(`${teakApi}/internal/accounts/${teakUserId}/copy`, {
  method: "POST",
  headers: { Authorization: `Bearer ${LOCAL_ADMIN_TOKEN}` },
});
const copyReport = copied.body as { ok: boolean; tables: { ok: boolean }[] };
console.log(
  `Copied ${teakUserId} into teak-api: ${copyReport.ok ? "every table equal" : "TABLES DIFFER"} (${copyReport.tables.length} tables)`
);
if (!copyReport.ok) {
  process.exit(1);
}

// 4. The scenario: each step runs on Convex, then on teak-api.
type Step = (backend: Backend) => Promise<{ body: unknown; status: number }>;
const id = (backend: Backend, name: string) => {
  const value = backend.ids.get(name);
  if (!value) {
    throw new Error(`${backend.name} has no card ${name}`);
  }
  return value;
};
const remember =
  (name: string, pick: (body: unknown) => string, step: Step): Step =>
  async (backend) => {
    const answer = await step(backend);
    backend.ids.set(name, pick(answer.body));
    return answer;
  };
const edit =
  (name: string, field: string, value?: unknown): Step =>
  (b) =>
    app(b, "cards:updateCardField", { cardId: id(b, name), field, value });

for (const backend of [convex, teak]) {
  for (const [name, cardId] of Object.entries({
    setupNote,
    setupLink,
    setupQuote,
  })) {
    backend.ids.set(name, cardId);
  }
}

const SCENARIO: [string, Step][] = [
  [
    "app createCard: a tagged note",
    remember("alpha", String, (b) =>
      app(b, "cards:createCard", {
        content: "Compare note alpha",
        tags: ["Shared", "alpha"],
      })
    ),
  ],
  [
    "app createCard: a link",
    remember("link", String, (b) =>
      app(b, "cards:createCard", { content: "https://example.com/compare-a" })
    ),
  ],
  [
    "app createCardWithOutcome: the same link again",
    (b) =>
      app(b, "cards:createCardWithOutcome", {
        content: "https://example.com/compare-a",
      }),
  ],
  [
    "v1 POST /v1/cards with an Idempotency-Key",
    remember(
      "beta",
      (body) => (body as { cardId: string }).cardId,
      (b) =>
        v1(
          b,
          "POST",
          "/v1/cards",
          { content: "Compare beta", tags: ["shared"], notes: "beta notes" },
          { "Idempotency-Key": `compare-${b.name}` }
        )
    ),
  ],
  [
    "v1 POST /v1/cards/bulk: two notes",
    async (b) => {
      const answer = await v1(b, "POST", "/v1/cards/bulk", {
        operation: "create",
        items: [
          { content: "Bulk one", tags: ["bulk"] },
          { content: "Bulk two" },
        ],
      });
      const results = (answer.body as { results: { cardId: string }[] })
        .results;
      b.ids.set("bulkOne", results[0]?.cardId ?? "");
      b.ids.set("bulkTwo", results[1]?.cardId ?? "");
      return answer;
    },
  ],
  [
    "app edit: new content",
    edit("alpha", "content", "Compare note alpha, edited"),
  ],
  [
    "app edit: recased and new tags",
    edit("alpha", "tags", ["SHARED", "alpha", "gamma"]),
  ],
  [
    "app edit: setup note's tags",
    edit("setupNote", "tags", ["setup", "lemons"]),
  ],
  ["app edit: favorite", edit("beta", "isFavorited", true)],
  ["app edit: notes", edit("setupQuote", "notes", "a quote's note")],
  ["app edit: title", edit("link", "metadataTitle", "Compare link")],
  [
    "app setCardPinned: alpha",
    (b) =>
      app(b, "cards:setCardPinned", { cardId: id(b, "alpha"), pinned: true }),
  ],
  [
    "app setCardPinned: beta",
    (b) =>
      app(b, "cards:setCardPinned", { cardId: id(b, "beta"), pinned: true }),
  ],
  [
    "app reorderPinnedCards",
    (b) =>
      app(b, "cards:reorderPinnedCards", {
        cardIds: [id(b, "alpha"), id(b, "beta")],
      }),
  ],
  ["app edit: link done", edit("link", "done")],
  ["app edit: note done (refused)", edit("alpha", "done")],
  [
    "app bulkUpdateCards: addTags",
    (b) =>
      app(b, "cards:bulkUpdateCards", {
        cardIds: [id(b, "bulkOne"), id(b, "bulkTwo")],
        action: "addTags",
        tags: ["Batch"],
      }),
  ],
  [
    "app bulkUpdateCards: removeTags",
    (b) =>
      app(b, "cards:bulkUpdateCards", {
        cardIds: [id(b, "bulkOne"), id(b, "bulkTwo")],
        action: "removeTags",
        tags: ["bulk"],
      }),
  ],
  [
    "app bulkUpdateCards: into the rule folder",
    (b) =>
      app(b, "cards:bulkUpdateCards", {
        cardIds: [id(b, "bulkTwo"), id(b, "setupNote")],
        action: "addToFolder",
        folderId: rulesFolder,
      }),
  ],
  [
    "v1 PATCH /v1/cards: title, folders, archive",
    (b) =>
      v1(b, "PATCH", `/v1/cards/${id(b, "beta")}`, {
        metadataTitle: "Beta title",
        folderIds: [readingFolder],
        isArchived: true,
      }),
  ],
  [
    "app createCard: a note linking to alpha",
    remember("linker", String, (b) =>
      app(b, "cards:createCard", {
        content: `See [[Alpha|teak:${id(b, "alpha")}]] and [[Quote|teak:${id(b, "setupQuote")}]]`,
      })
    ),
  ],
  ["app edit: bulk two to Trash", edit("bulkTwo", "delete")],
  ["app edit: bulk two back", edit("bulkTwo", "restore")],
  ["app edit: bulk one to Trash", edit("bulkOne", "delete")],
  [
    "app permanentDeleteCard: bulk one",
    (b) => app(b, "cards:permanentDeleteCard", { id: id(b, "bulkOne") }),
  ],
  ["app edit: alpha to Trash", edit("alpha", "delete")],
  ["app emptyTrash", (b) => app(b, "cards:emptyTrash")],
  [
    "v1 DELETE: linker to Trash",
    (b) => v1(b, "DELETE", `/v1/cards/${id(b, "linker")}`),
  ],
  [
    "v1 restore: linker",
    (b) => v1(b, "POST", `/v1/cards/${id(b, "linker")}/restore`),
  ],
  [
    "v1 pin: linker",
    (b) =>
      v1(b, "PATCH", `/v1/cards/${id(b, "linker")}/pin`, { isPinned: true }),
  ],
  [
    "v1 undone: link",
    (b) => v1(b, "DELETE", `/v1/cards/${id(b, "link")}/done`),
  ],
  [
    "v1 favorite: setup link",
    (b) =>
      v1(b, "PATCH", `/v1/cards/${id(b, "setupLink")}/favorite`, {
        isFavorited: true,
      }),
  ],
  [
    "v1 bulk: archive the quote",
    (b) =>
      v1(b, "POST", "/v1/cards/bulk", {
        operation: "archive",
        items: [{ cardId: id(b, "setupQuote") }],
      }),
  ],
  // Phase 12: folders and rule runs, tags, highlights, settings, API keys.
  [
    "app addCardsToFolder",
    (b) =>
      app(b, "folders:addCardsToFolder", {
        folderId: readingFolder,
        cardIds: [id(b, "setupNote"), id(b, "setupQuote")],
      }),
  ],
  [
    "app updateFolder starts a rule run",
    remember(
      "readingRun",
      (body) => (body as { ruleRunId: string }).ruleRunId,
      (b) =>
        app(b, "folders:updateFolder", {
          folderId: readingFolder,
          autoTags: ["reading"],
        })
    ),
  ],
  [
    "app undoFolderRuleRun",
    (b) =>
      app(b, "folders:undoFolderRuleRun", {
        folderId: readingFolder,
        runId: id(b, "readingRun"),
      }),
  ],
  [
    "app createFolder (smart)",
    remember(
      "smartFolder",
      (body) => (body as { _id: string })._id,
      (b) =>
        app(b, "folders:createFolder", {
          name: "Lemon notes",
          kind: "smart",
          query: "lemons",
        })
    ),
  ],
  [
    "app updateFolder (rename)",
    (b) =>
      app(b, "folders:updateFolder", {
        folderId: id(b, "smartFolder"),
        name: "Lemony",
      }),
  ],
  [
    "app setCardFolders (into a rule folder)",
    (b) =>
      app(b, "folders:setCardFolders", {
        cardId: id(b, "setupLink"),
        folderIds: [readingFolder, rulesFolder],
      }),
  ],
  [
    "app removeCardsFromFolder",
    (b) =>
      app(b, "folders:removeCardsFromFolder", {
        folderId: readingFolder,
        cardIds: [id(b, "setupQuote")],
      }),
  ],
  [
    "app deleteFolder",
    (b) => app(b, "folders:deleteFolder", { folderId: id(b, "smartFolder") }),
  ],
  [
    "app restoreFolder",
    (b) => app(b, "folders:restoreFolder", { folderId: id(b, "smartFolder") }),
  ],
  [
    "v1 createFolder",
    remember(
      "apiFolder",
      (body) => (body as { id: string }).id,
      (b) => v1(b, "POST", "/v1/folders", { name: "From the API" })
    ),
  ],
  [
    "v1 updateFolder",
    (b) =>
      v1(b, "PATCH", `/v1/folders/${id(b, "apiFolder")}`, {
        name: "From the API, renamed",
      }),
  ],
  [
    "v1 addCardsToFolder",
    (b) =>
      v1(b, "POST", `/v1/folders/${id(b, "apiFolder")}/cards`, {
        cardIds: [id(b, "setupNote")],
      }),
  ],
  [
    "v1 removeCardsFromFolder",
    (b) =>
      v1(b, "DELETE", `/v1/folders/${id(b, "apiFolder")}/cards`, {
        cardIds: [id(b, "setupNote")],
      }),
  ],
  [
    "v1 deleteFolder",
    (b) => v1(b, "DELETE", `/v1/folders/${id(b, "apiFolder")}`),
  ],
  [
    "app startTagOperation (rename)",
    (b) =>
      app(b, "tags:startTagOperation", {
        kind: "rename",
        from: "shared",
        to: "common",
      }),
  ],
  [
    "app getLatestTagOperation: the rename finishes",
    async (b) => {
      const deadline = Date.now() + 60_000;
      for (;;) {
        const answer = await app(b, "tags:getLatestTagOperation");
        const status = (answer.body as { status?: string } | null)?.status;
        if (status === "completed" || Date.now() > deadline) {
          return { status: answer.status, body: { code: status ?? null } };
        }
        await sleep(1000);
      }
    },
  ],
  [
    "v1 mergeTags",
    (b) => v1(b, "POST", "/v1/tags/merge", { from: "Setup", into: "common" }),
  ],
  ["v1 deleteTag", (b) => v1(b, "POST", "/v1/tags/delete", { tag: "auto" })],
  ["app requestTagSummary", (b) => app(b, "tags:requestTagSummary")],
  [
    "v1 createHighlight",
    (b) =>
      v1(b, "POST", `/v1/cards/${id(b, "setupLink")}/highlights`, {
        quote: "Example Domain",
      }),
  ],
  [
    "app setLocale",
    (b) => app(b, "settings/preferences:setLocale", { locale: "fr" }),
  ],
  ["app inbound enable", (b) => app(b, "inbound/settings:enable")],
  [
    "app createUserApiKey",
    remember(
      "parityKey",
      (body) => (body as { id: string }).id,
      (b) => app(b, "apiKeys:createUserApiKey", { name: "parity" })
    ),
  ],
  [
    "app rotateUserApiKey",
    remember(
      "parityKeyRotated",
      (body) => (body as { id: string }).id,
      (b) => app(b, "apiKeys:rotateUserApiKey", { keyId: id(b, "parityKey") })
    ),
  ],
  [
    "app revokeUserApiKey",
    (b) =>
      app(b, "apiKeys:revokeUserApiKey", { keyId: id(b, "parityKeyRotated") }),
  ],
];

const codeOf = (body: unknown) =>
  body && typeof body === "object" && "code" in body
    ? String((body as { code: unknown }).code)
    : null;

const steps: {
  convex: { code: string | null; status: number };
  same: boolean;
  step: string;
  teak: { code: string | null; status: number };
}[] = [];
for (const [title, step] of SCENARIO) {
  const a = await step(convex);
  const b = await step(teak);
  const same = a.status === b.status && codeOf(a.body) === codeOf(b.body);
  steps.push({
    step: title,
    same,
    convex: { status: a.status, code: codeOf(a.body) },
    teak: { status: b.status, code: codeOf(b.body) },
  });
  console.log(
    `${same ? "same" : "DIFFERS"}  ${title}: ${a.status}${codeOf(a.body) ? ` ${codeOf(a.body)}` : ""}${same ? "" : ` vs ${b.status} ${codeOf(b.body) ?? ""}`}`
  );
}

// 5. Both sides' rows.
const READ_PAGE = getFunctionName(internal.accountCopy.readPage);
const secret = e2eWorkflowRpcSecret(convexSite);
const convexDocuments = async (table: string) => {
  const docs: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  do {
    const body = JSON.stringify({
      kind: "query",
      name: READ_PAGE,
      args: { table, userId: teakUserId, cursor, numItems: 500 },
    });
    const signed = await signWorkflowRpcRequest({
      body,
      convexSiteUrl: convexSite,
      secret,
    });
    const answer = await call(signed.url, {
      method: "POST",
      headers: signed.headers,
      body,
    });
    const value = (
      answer.body as {
        value: { cursor: string | null; docs: Record<string, unknown>[] };
      }
    ).value;
    docs.push(...value.docs);
    cursor = value.cursor;
  } while (cursor);
  return docs;
};
const teakDocuments = async (table: string) => {
  const answer = await call(
    `${teakApi}/internal/accounts/${teakUserId}/documents/${table}`,
    { headers: { Authorization: `Bearer ${LOCAL_ADMIN_TOKEN}` } }
  );
  return answer.status === 200
    ? (answer.body as { docs: Record<string, unknown>[] }).docs
    : null;
};

// 6. Normalized, so what differs is only what the writes left differently.
const TIMES = new Set([
  "addedAt",
  "archivedAt",
  "cardCreatedAt",
  "cardCreationTime",
  "cardSavedAt",
  "completedAt",
  "computedAt",
  "createdAt",
  "deletedAt",
  "expiresAt",
  "labelAt",
  "lastUsedAt",
  "pendingPageSnapshotAt",
  "pendingVectorDeleteAt",
  "revokedAt",
  "refreshingSince",
  "savedAt",
  "shardedAt",
  "sourceUpdatedAt",
  "updatedAt",
]);
/**
 * Fields card processing writes (phase 13), an embedding job's state, and an
 * API key's secret parts, which each side mints at random, and the hash of
 * the Idempotency-Key, which differs per backend on purpose.
 */
const SET_ASIDE = new Map<string, readonly string[]>(
  Object.entries({
    "apiKeys:apiKeys": ["hash", "lookupPrefix"],
    // The scenario sends each backend its own Idempotency-Key.
    apiIdempotencyKeys: ["keyHash"],
    cards: ["processingStatus", "metadataStatus"],
    cardEmbeddings: [
      "dueAt",
      "attempts",
      "lastError",
      "leaseUntil",
      "embeddedAt",
    ],
  })
);
/** Tables whose rows spread a count over shards picked by card ID. */
interface ShardCount {
  activeCardCount: number;
  count: number;
  folderId: string;
}
const TOTALS = new Map<string, (docs: ShardCount[]) => unknown[]>(
  Object.entries({
    userCardUsageShards: (docs) => [
      {
        total: docs.reduce((sum, doc) => sum + doc.activeCardCount, 0),
        rows: docs.length,
      },
    ],
    folderCardCounts: (docs) => {
      const totals = new Map<string, number>();
      for (const doc of docs) {
        totals.set(doc.folderId, (totals.get(doc.folderId) ?? 0) + doc.count);
      }
      return [...totals].map(([folderId, count]) => ({ folderId, count }));
    },
  } as Record<string, (docs: ShardCount[]) => unknown[]>)
);
const toConvexIds = new Map<string, string>();
for (const [name, teakId] of teak.ids) {
  toConvexIds.set(teakId, convex.ids.get(name) as string);
}

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : Number(a > b)
          )
        )
      : inner
  );

/** Times inside a stored object (a replayed answer's card) become their presence. */
const withoutTimes = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(withoutTimes);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, inner]) => [
        key,
        TIMES.has(key) && inner !== null ? "<time>" : withoutTimes(inner),
      ])
    );
  }
  return value;
};

const normalize = (
  table: string,
  docs: Record<string, unknown>[],
  side: Backend
): string[] => {
  const shaped = docs.map((doc) => {
    const next: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(doc)) {
      if (
        field === "_id" ||
        field === "_creationTime" ||
        SET_ASIDE.get(table)?.includes(field)
      ) {
        continue;
      }
      if (TIMES.has(field)) {
        next[field] = "<time>";
      } else if (field === "shuffleKey") {
        next[field] = "<random>";
      } else {
        next[field] = withoutTimes(value);
      }
    }
    return next;
  });
  const rows = TOTALS.get(table)?.(shaped as unknown as ShardCount[]) ?? shaped;
  return rows
    .map((row) => {
      let text = canonical(row);
      if (side === teak) {
        for (const [teakId, convexId] of toConvexIds) {
          text = text.replaceAll(teakId, convexId);
        }
      }
      return text;
    })
    .sort();
};
const digest = (rows: string[]) =>
  createHash("sha256").update(rows.join("\n")).digest("hex");

/** Reads both sides until Convex's follow-ups stop changing it. */
const snapshot = async () => {
  const tables: Record<string, { convex: string[]; teak: string[] }> = {};
  for (const table of COPIED_TABLES) {
    const teakDocs = await teakDocuments(table);
    if (teakDocs === null) {
      continue;
    }
    tables[table] = {
      convex: normalize(table, await convexDocuments(table), convex),
      teak: normalize(table, teakDocs, teak),
    };
  }
  return tables;
};
await sleep(16_000);
let tables = await snapshot();
for (let round = 0; round < 10; round += 1) {
  await sleep(3000);
  const next = await snapshot();
  const settled = Object.keys(next).every(
    (table) =>
      digest(next[table]?.convex ?? []) === digest(tables[table]?.convex ?? [])
  );
  tables = next;
  if (settled) {
    break;
  }
}

const report = Object.entries(tables).map(([table, sides]) => {
  const same = digest(sides.convex) === digest(sides.teak);
  const onlyConvex = sides.convex.filter((row) => !sides.teak.includes(row));
  const onlyTeak = sides.teak.filter((row) => !sides.convex.includes(row));
  return {
    table,
    same,
    convex: { count: sides.convex.length, hash: digest(sides.convex) },
    teakApi: { count: sides.teak.length, hash: digest(sides.teak) },
    ...(same
      ? {}
      : {
          onlyConvex: onlyConvex.slice(0, 5),
          onlyTeakApi: onlyTeak.slice(0, 5),
        }),
  };
});

console.log("\nTable                        Convex  teak-api  Result");
for (const row of report) {
  console.log(
    `${row.table.padEnd(28)} ${String(row.convex.count).padStart(6)}  ${String(row.teakApi.count).padStart(8)}  ${row.same ? `same ${row.convex.hash.slice(0, 12)}` : "DIFFERS"}`
  );
  if (!row.same) {
    console.log(
      JSON.stringify(
        { onlyConvex: row.onlyConvex, onlyTeakApi: row.onlyTeakApi },
        null,
        2
      )
    );
  }
}
const differingSteps = steps.filter((step) => !step.same).length;
const differingTables = report.filter((row) => !row.same).length;
console.log(
  `\n${steps.length} steps, ${differingSteps} answered differently; ${report.length} tables, ${differingTables} differ.`
);
if (jsonPath) {
  writeFileSync(
    jsonPath,
    `${JSON.stringify({ teakUserId, steps, tables: report, setAside: Object.fromEntries(SET_ASIDE) }, null, 2)}\n`
  );
}
process.exit(differingSteps + differingTables > 0 ? 1 : 0);

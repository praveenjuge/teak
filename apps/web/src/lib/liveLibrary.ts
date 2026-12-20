import { type LibraryChange, libraryChanges } from "@teak/api/live";
import { Effect, Fiber, Stream } from "effect";
import { Socket } from "effect/socket";
import { refreshLiveQueries } from "./appQueryClient";
import type { AppStore, Query } from "./appStore/store";
import { patchLiveGrid } from "./liveGrid";
import { localLibraryChanged, readsLocally } from "./localLibrary/reader";

// Live library updates: the account's vault says over a WebSocket which
// cards and tables a write changed (`@teak/api/live`), and the store reads
// again only what shows them. Loaded on its own once someone is signed in;
// it takes what it needs from the app as arguments, so its chunk holds only
// the socket and doesn't split the app's own modules into more chunks.

const APP_QUERY_ROOT = "app";

export interface LiveLibraryOptions {
  /** The API base, such as `https://teakvault.com/api`. */
  readonly apiBase: string;
  readonly onLive: (up: boolean) => void;
  /** The signed-in person's access token, or null when signed out. */
  readonly token: Effect.Effect<string | null>;
}

const ACCOUNT_READS: ReadonlySet<string> = new Set([
  "getBilling",
  "getEmailSaving",
  "listApiKeys",
  "listConnections",
]);

const ONE_CARD_READS: ReadonlySet<string> = new Set([
  "getCard",
  "getCardLinkCheck",
  "getCardSimilarSummary",
  "listCardBacklinks",
  "listCardLinkTargets",
  "listHighlights",
]);

const CARD_LISTS = ["listCards", "listLibraryCards"];

const TABLE_READS: Readonly<Record<string, readonly string[]>> = {
  card_links: ["getCardLinkCheck", "listCardBacklinks", "listCardLinkTargets"],
  export_jobs: ["getLatestExport"],
  folder_cards: ["getFolder", "listFolders", ...CARD_LISTS],
  folder_rule_runs: ["getFolderRuleRun", "previewFolderRule"],
  folders: ["getFolder", "listFolders", "previewFolderRule", ...CARD_LISTS],
  highlights: ["listHighlights"],
  import_jobs: ["getLatestImport", "listImportFailures"],
  link_paste_jobs: ["getLinkPaste"],
  tag_operations: ["getLatestTagOperation", "getTagOperation", "getTagSummary"],
};

const stringsOf = (value: unknown, into: Set<string>, depth = 0) => {
  if (typeof value === "string") {
    into.add(value);
  } else if (value && typeof value === "object" && depth < 4) {
    for (const nested of Object.values(value)) {
      stringsOf(nested, into, depth + 1);
    }
  }
  return into;
};

/**
 * Whether a read shows something `change` wrote. A table the app doesn't
 * know reads everything again, as a resync does.
 */
export const showsChange =
  (change: LibraryChange) =>
  ({ queryKey }: Query): boolean => {
    const [root, operation, args] = queryKey as [unknown, string, unknown];
    if (root !== APP_QUERY_ROOT) {
      return false;
    }
    if (change.resync) {
      return true;
    }
    for (const table of change.tables) {
      if (table === "card_opens") {
        const input = args as { query?: { sort?: string } } | undefined;
        if (CARD_LISTS.includes(operation) && input?.query?.sort === "opened") {
          return true;
        }
        continue;
      }
      const reads = TABLE_READS[table];
      if (!reads || reads.includes(operation)) {
        return true;
      }
    }
    if (change.cardIds.length === 0 || ACCOUNT_READS.has(operation)) {
      return false;
    }
    if (!ONE_CARD_READS.has(operation)) {
      return true;
    }
    const named = stringsOf(args, new Set());
    return change.cardIds.some((id) => named.has(id));
  };

export const followLibrary = (
  store: AppStore,
  { apiBase, onLive, token }: LiveLibraryOptions
) =>
  libraryChanges({ apiBase, token }).pipe(
    Stream.runForEach((change) =>
      Effect.gen(function* () {
        if (change.resync) {
          onLive(true);
        }
        const patched = yield* patchLiveGrid(store, change);
        const shows = showsChange(change);
        // Lists the local copy answers read again once it has the change.
        localLibraryChanged();
        refreshLiveQueries(
          store,
          (query) =>
            query.queryKey !== patched &&
            !readsLocally(query.queryKey) &&
            shows(query)
        );
      })
    ),
    Effect.ensuring(Effect.sync(() => onLive(false))),
    Effect.provide(Socket.layerWebSocketConstructorGlobal),
    Effect.withSpan("live.followLibrary")
  );

export const startLiveLibrary = (
  store: AppStore,
  options: LiveLibraryOptions
) => {
  const fiber = Effect.runFork(followLibrary(store, options));
  return () => {
    Effect.runFork(Fiber.interrupt(fiber));
  };
};

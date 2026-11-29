import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const CONVEX_DIR = "packages/convex";
const HELPER = "packages/convex/boundedRead.ts";

const RAW_TAKE = /\.\s*take\s*\(/g;
const NOT_BACKEND_CODE =
  /(^|\/)(node_modules|_generated|__tests__|edge)\/|\.(test|test-utils|d)\.ts$/;

// The raw `.take(` calls still in each file, by argument. Only ever remove.
const SHRINK_ONLY_LEGACY: Record<string, string[]> = {
  "packages/convex/accountDeletion.ts": ["2", "2"],
  "packages/convex/accountDeletion/batch.ts": ["21", "1", "1", "1", "1", "3"],
  "packages/convex/accountDeletion/cards.ts": [
    "ACCOUNT_CARD_TAG_DELETE_BATCH_SIZE + 1",
    "MAX_FOLDERS_PER_CARD",
  ],
  "packages/convex/accountDeletion/start.ts": ["2"],
  "packages/convex/accountDeletion/state.ts": ["2"],
  "packages/convex/accountDeletion/tables.ts": ["page"],
  "packages/convex/accountDeletion/workflowRun.ts": ["20", "20"],
  "packages/convex/accountDeletionJobs.ts": ["2"],
  "packages/convex/apiKeys.ts": ["LIST_LIMIT"],
  "packages/convex/card/cardLinks.ts": [
    "1",
    "1",
    "MAX_CARD_LINKS * 2",
    "DELETE_PAGE_SIZE",
    "DELETE_PAGE_SIZE - outgoing.length",
    "SUGGESTION_SCAN_LIMIT",
    "SUGGESTION_SCAN_LIMIT",
    "BACKLINK_SCAN_LIMIT",
  ],
  "packages/convex/card/cardUsage.ts": [
    "CARD_USAGE_TOTAL_SHARDS + 1",
    "FREE_TIER_LIMIT",
    "CARD_USAGE_TOTAL_SHARDS + 1",
    "CARD_USAGE_SCAN_LIMIT",
    "CARD_USAGE_SCAN_LIMIT",
    "CARD_USAGE_SCAN_LIMIT",
  ],
  "packages/convex/card/defaultCards.ts": ["10", "50"],
  "packages/convex/card/listQuery.ts": ["limit", "limit"],
  "packages/convex/card/onCardChanged.ts": ["1", "budget", "1"],
  "packages/convex/card/pageSnapshots.ts": ["2"],
  "packages/convex/card/pasteLinks.ts": ["SWEEP_PAGE"],
  "packages/convex/card/pins.ts": ["MAX_PINNED_CARDS + 1"],
  "packages/convex/card/processingRuns.ts": ["20"],
  "packages/convex/card/quota.ts": ["FREE_TIER_LIMIT"],
  "packages/convex/card/textContents.ts": ["MAX_TEXT_ROWS_PER_CARD"],
  "packages/convex/card/topSites.ts": [
    "TOP_SITES_SCAN_LIMIT",
    "TOP_SITES_TEXT_SCAN_LIMIT",
  ],
  "packages/convex/card/trashCleanup.ts": ["limit"],
  "packages/convex/dataExport.ts": [
    "RECENT_JOBS_SCAN",
    "RECENT_JOBS_SCAN",
    "limit",
  ],
  "packages/convex/dataImport.ts": [
    "IMPORT_FAILURE_SAMPLE_LIMIT",
    "limit",
    "limit",
  ],
  "packages/convex/devSeed.ts": ["ONBOARDING_CARDS.length + 1"],
  "packages/convex/devSeed/aiLanguages.ts": ["MAX_REPORT_CARDS"],
  "packages/convex/devSeed/packs.ts": ["fillTo"],
  "packages/convex/embedding/state.ts": ["EMBED_CLAIM_MAX_CARDS * 2", "500"],
  "packages/convex/fileUploads.ts": ["Math.min(limit, 50)"],
  "packages/convex/folder/folderRows.ts": [
    "FOLDER_CARD_COUNT_SHARDS + 1",
    "MAX_FOLDERS_PER_CARD * 2",
  ],
  "packages/convex/folder/folders.ts": ["FOLDER_DELETE_BATCH_SIZE"],
  "packages/convex/folder/rules.ts": [
    "FOLDER_RULE_BATCH_SIZE",
    "FOLDER_RULE_CLEANUP_BATCH_SIZE",
    "10",
    "FOLDER_RULE_CLEANUP_BATCH_SIZE",
    "FOLDER_RULE_CLEANUP_BATCH_SIZE",
    "FOLDER_RULE_CLEANUP_BATCH_SIZE",
    "10",
    "FOLDER_RULE_CLEANUP_BATCH_SIZE",
  ],
  "packages/convex/highlight/highlightRows.ts": ["MAX_HIGHLIGHTS_PER_CARD * 2"],
  "packages/convex/highlight/highlights.ts": ["MAX_HIGHLIGHTS_PER_CARD * 2"],
  "packages/convex/inbound/ingest.ts": ["MAX_SENDER_ROWS", "PRUNE_BATCH"],
  "packages/convex/publicApi/cards.ts": [
    "SHUFFLE_SET_ROWS",
    "SHUFFLE_SET_ROWS",
  ],
  "packages/convex/publicApiTombstones.ts": [
    "PRUNE_ON_WRITE_LIMIT",
    "PRUNE_BATCH_SIZE",
  ],
  "packages/convex/search/resultCache.ts": ["CLEANUP_BATCH"],
  "packages/convex/search/searchCardsPaginated.ts": [
    "SHUFFLE_ROW_LIMIT",
    "SHUFFLE_ROW_LIMIT",
  ],
  "packages/convex/search/searchReads.ts": [
    "limit",
    "sourceLimit",
    "limit",
    "textLimit",
    "textLimit",
  ],
  "packages/convex/storage/ownership.ts": ["2"],
  "packages/convex/tag/tagSummary.ts": ["TAG_COUNT_FOLD_ROWS"],
  "packages/convex/workflowDispatch.ts": [
    "pageSize",
    "10",
    "10",
    "HEALTH_SCAN_LIMIT",
    "HEALTH_SCAN_LIMIT",
    "HEALTH_SCAN_LIMIT",
    "100",
    "200",
    "200",
  ],
  "packages/convex/workos/applicationDisconnect.ts": ["2", "100", "2"],
  "packages/convex/workos/identity.ts": ["2"],
  "packages/convex/workos/users.ts": ["EMAIL_HOLDER_ROWS"],
  "packages/convex/workosConsents.ts": ["2"],
};

const takeArguments = (source: string): string[] =>
  [...source.matchAll(RAW_TAKE)].map((match) => {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0 && end < source.length) {
      if (source[end] === "(") {
        depth += 1;
      } else if (source[end] === ")") {
        depth -= 1;
      }
      end += 1;
    }
    return source
      .slice(start, end - 1)
      .replace(/\s+/g, " ")
      .trim();
  });

const rawTakes = (): Map<string, string[]> => {
  const found = new Map<string, string[]>();
  for (const file of new Bun.Glob("**/*.ts").scanSync(join(ROOT, CONVEX_DIR))) {
    const path = `${CONVEX_DIR}/${file}`;
    if (NOT_BACKEND_CODE.test(file) || path === HELPER) {
      continue;
    }
    const args = takeArguments(readFileSync(join(ROOT, path), "utf8"));
    if (args.length > 0) {
      found.set(path, args);
    }
  }
  return found;
};

const without = (items: string[], remove: string[]): string[] => {
  const left = [...items];
  for (const item of remove) {
    const at = left.indexOf(item);
    if (at !== -1) {
      left.splice(at, 1);
    }
  }
  return left;
};

describe("Convex reads say when they stop early", () => {
  test("no new raw .take( in packages/convex", () => {
    const added = [...rawTakes()]
      .map(([file, args]) => ({
        file,
        takes: without(args, SHRINK_ONLY_LEGACY[file] ?? []).map(
          (arg) => `.take(${arg})`
        ),
      }))
      .filter(({ takes }) => takes.length > 0);
    expect(
      added,
      ".take(n) returns at most n rows and never says it left any behind, so code that reads them as every row skips data. Read with readBounded(query, n) from packages/convex/boundedRead.ts and act on `truncated`: page on it, report it, or drop the rest on purpose. Use .first() for one row and .unique() for exactly one."
    ).toEqual([]);
  });

  test("the legacy list only holds raw .take( calls still there", () => {
    const found = rawTakes();
    expect(
      Object.entries(SHRINK_ONLY_LEGACY)
        .map(([file, args]) => ({
          file,
          gone: without(args, found.get(file) ?? []),
        }))
        .filter(({ gone }) => gone.length > 0),
      "These raw .take( calls are gone. Remove them from SHRINK_ONLY_LEGACY in scripts/repo/convex-bounded-reads.test.ts."
    ).toEqual([]);
  });
});

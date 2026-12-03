import { join } from "node:path";
import { readStackState } from "../lib/stack-state.ts";
import { LOCAL_ADMIN_TOKEN } from "./teak-api.ts";

// Copies one account from Convex into teak-api and prints the check of every
// table: `bun scripts/dev/copy-account.ts <teakUserId>`. It asks this
// checkout's running teak-api (`bun run dev` or the local stack) unless
// `--origin` names another; a deployed teak-api needs its token in
// TEAK_API_ADMIN_TOKEN. Convex is only read, so it can run again any time.
// Exits 1 when any table differs.

interface TableReport {
  failed: { error: string; id: string }[];
  home: string;
  ok: boolean;
  removed: number;
  source: { count: number; hash: string };
  table: string;
  target: { count: number; hash: string };
  written: number;
}

interface CopyReport {
  finishedAt: number;
  ok: boolean;
  searchIndexes: string | null;
  startedAt: number;
  tables: TableReport[];
}

const ROOT = join(import.meta.dir, "../..");

const usage = () => {
  console.error(
    "Usage: bun scripts/dev/copy-account.ts <teakUserId> [--origin <teak-api origin>] [--json]"
  );
  process.exit(2);
};

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args.splice(index, 2)[1];
};
const json = args.includes("--json");
const origin =
  flag("--origin") ?? readStackState(ROOT)?.urls.teakApiOrigin ?? null;
const userId = args.find((arg) => arg !== "--json");
if (!(userId && origin)) {
  if (!origin) {
    console.error("No running teak-api: start one with `bun run dev`.");
  }
  usage();
}

const response = await fetch(
  `${origin}/internal/accounts/${encodeURIComponent(userId ?? "")}/copy`,
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.TEAK_API_ADMIN_TOKEN ?? LOCAL_ADMIN_TOKEN}`,
    },
  }
);
if (!response.ok) {
  console.error(
    `teak-api answered ${response.status}: ${await response.text()}`
  );
  process.exit(1);
}
const report = (await response.json()) as CopyReport;
if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.table(
    report.tables.map((table) => ({
      table: table.table,
      home: table.home,
      convex: table.source.count,
      "teak-api": table.target.count,
      written: table.written,
      removed: table.removed,
      digest: table.source.hash === table.target.hash ? "same" : "DIFFERS",
      failed: table.failed.length,
    }))
  );
  for (const table of report.tables) {
    for (const row of table.failed) {
      console.log(`${table.table} ${row.id}: ${row.error}`);
    }
  }
  console.log(
    `${report.ok ? "No differences" : "DIFFERENCES FOUND"}; search indexes ${report.searchIndexes ?? "match"}; ${report.finishedAt - report.startedAt} ms`
  );
}
process.exit(report.ok ? 0 : 1);

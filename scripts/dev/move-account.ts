import { join } from "node:path";
import { readStackState } from "../lib/stack-state.ts";
import { LOCAL_ADMIN_TOKEN } from "./teak-api.ts";

// The routing table's operator commands (apps/api-worker, src/router):
//
//   bun scripts/dev/move-account.ts move <teakUserId>     move one account
//   bun scripts/dev/move-account.ts status <teakUserId>   its row and moves
//   bun scripts/dev/move-account.ts backfill              record every
//                                                          Convex account
//
// It asks this checkout's running teak-api unless `--origin` names another;
// a deployed teak-api needs its token in TEAK_API_ADMIN_TOKEN. A move runs
// again safely: it starts over after a failure before its commit, and
// finishes what is left after one. Exits 1 when the move or a call fails.

const ROOT = join(import.meta.dir, "../..");

interface MoveStep {
  detail?: unknown;
  outcome: string;
  step: string;
}

const usage = () => {
  console.error(
    "Usage: bun scripts/dev/move-account.ts <move|status> <teakUserId> | backfill [--origin <teak-api origin>] [--json]"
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
const [command, userId] = args.filter((arg) => arg !== "--json");
if (!origin) {
  console.error("No running teak-api: start one with `bun run dev`.");
  usage();
}
if (
  !(
    command === "backfill" ||
    ((command === "move" || command === "status") && userId)
  )
) {
  usage();
}

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${origin}/internal${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.TEAK_API_ADMIN_TOKEN ?? LOCAL_ADMIN_TOKEN}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = (await response.json().catch(() => null)) as unknown;
  return { answer, status: response.status };
};

const printSteps = (steps: MoveStep[]) => {
  for (const step of steps) {
    const detail =
      step.detail === undefined ? "" : ` ${JSON.stringify(step.detail)}`;
    console.log(`  ${step.outcome.padEnd(7)} ${step.step}${detail}`);
  }
};

if (command === "backfill") {
  let cursor: string | null = null;
  let seen = 0;
  let added = 0;
  do {
    const { answer, status } = await call("POST", "/router/backfill", {
      cursor,
    });
    if (status !== 200) {
      console.error(`teak-api answered ${status}: ${JSON.stringify(answer)}`);
      process.exit(1);
    }
    const page = answer as {
      added: number;
      cursor: string | null;
      seen: number;
    };
    seen += page.seen;
    added += page.added;
    cursor = page.cursor;
    console.log(`${seen} accounts seen, ${added} added`);
  } while (cursor);
  process.exit(0);
}

const path = `/accounts/${encodeURIComponent(userId ?? "")}`;
if (command === "status") {
  const { answer, status } = await call("GET", `${path}/route`);
  if (json || status !== 200) {
    console.log(JSON.stringify(answer, null, 2));
    process.exit(status === 200 ? 0 : 1);
  }
  const { account, moves } = answer as {
    account: { backend: string; move_id: string | null } | null;
    moves: {
      id: string;
      outcome: string;
      error: string | null;
      steps: MoveStep[];
    }[];
  };
  console.log(`backend: ${account?.backend ?? "(no row: Convex, or new)"}`);
  for (const move of moves) {
    console.log(
      `move ${move.id}: ${move.outcome}${move.error ? ` (${move.error})` : ""}`
    );
    printSteps(move.steps);
  }
  process.exit(0);
}

console.log(`Moving ${userId}; this takes about a minute plus the copy.`);
const { answer, status } = await call("POST", `${path}/move`);
if (json) {
  console.log(JSON.stringify(answer, null, 2));
} else {
  const result = answer as {
    error: string | null;
    moveId: string;
    outcome: string;
    steps: MoveStep[];
  } | null;
  if (!result?.steps) {
    console.error(`teak-api answered ${status}: ${JSON.stringify(answer)}`);
    process.exit(1);
  }
  console.log(
    `move ${result.moveId}: ${result.outcome}${result.error ? ` (${result.error})` : ""}`
  );
  printSteps(result.steps);
}
process.exit(status === 200 ? 0 : 1);

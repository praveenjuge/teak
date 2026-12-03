import { spawn } from "node:child_process";
import { readStackState } from "@teak/scripts/lib/stack-state";
import { LOCAL_ADMIN_TOKEN } from "@teak/scripts/lib/teak-api-local";
import { findEmulatorUser } from "./emulator";

const CONVEX_DIR = new URL("../../../convex/", import.meta.url).pathname;
const ROOT = new URL("../../../../", import.meta.url).pathname;

/** Runs a Convex function on the stack's local backend; answers its output. */
const convexRun = async (fn: string, args: unknown): Promise<string> => {
  const { CONVEX_DEPLOY_KEY: _cloudKey, ...env } = process.env;
  const proc = spawn("bunx", ["convex", "run", fn, JSON.stringify(args)], {
    cwd: CONVEX_DIR,
    env: { ...env, CONVEX_AGENT_MODE: "anonymous" },
  });
  let output = "";
  let stdout = "";
  proc.stdout.on("data", (chunk) => {
    stdout += String(chunk);
    output += String(chunk);
  });
  proc.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const code = await new Promise<number | null>((resolve) => {
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(`${fn} failed: ${output}`);
  }
  return stdout;
};

/**
 * On a teak-api stack, copies the account into teak-api again after a seed,
 * which writes to Convex: accounts start there until they move.
 */
const copyIntoTeakApi = async (workosUserId: string) => {
  const state = readStackState(ROOT);
  const origin = state?.urls.teakApiOrigin;
  if (state?.backend !== "teak-api" || !origin) {
    return;
  }
  const owner = JSON.parse(
    await convexRun("workos/identity:resolveWorkosOwner", {
      workosUserId,
      verification: { kind: "stored" },
    })
  ) as { status: string; teakUserId?: string };
  if (owner.status !== "ok" || !owner.teakUserId) {
    throw new Error(`No Teak owner for ${workosUserId}`);
  }
  const response = await fetch(
    `${origin}/internal/accounts/${owner.teakUserId}/copy`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${LOCAL_ADMIN_TOKEN}` },
    }
  );
  const report = (await response.json()) as { ok?: boolean };
  if (!(response.ok && report.ok)) {
    throw new Error(`Copying the seeded account failed: ${response.status}`);
  }
};

/**
 * Adds a `devSeed:seedScenario` pack to an E2E account, as `bunx convex run`
 * does from packages/convex. While the stack runs, packages/convex/.env.local
 * selects its local backend; a cloud deploy key is never passed on, so this
 * can only reach the local anonymous backend (as the stack's own Convex CLI
 * calls do, `scripts/dev/local-stack/backend.ts`). On a teak-api stack the
 * account is copied into teak-api afterwards.
 */
export const seedScenario = async (
  email: string,
  scenario: string,
  options: { origin?: string } = {}
) => {
  const user = await findEmulatorUser(email);
  if (!user) {
    throw new Error(`No emulator user for ${email}`);
  }
  await convexRun("devSeed:seedScenario", {
    workosUserId: user.id,
    scenario,
    ...options,
  }).catch((error: Error) => {
    throw new Error(`Seeding ${scenario} failed: ${error.message}`);
  });
  await copyIntoTeakApi(user.id);
};

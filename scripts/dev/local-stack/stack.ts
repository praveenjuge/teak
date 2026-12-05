import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { api } from "@teak/convex";
import { ConvexHttpClient } from "convex/browser";
import {
  recordStartingStack,
  type StackState,
  type StackUrls,
  stackStatePath,
  stopGroup,
  waitFor,
} from "../../lib/stack-state.ts";
import {
  type RunningTeakApi,
  startTeakApi,
  teakApiOrigin,
} from "../teak-api.ts";
import { isPortInUse, type WorktreePorts } from "../worktree-env.ts";
import { localBackendEnv } from "./backend.ts";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  edgeApiUrl,
  emulatorWebEnv,
  stackUrls,
} from "./config.ts";
import {
  coreWorkerDeploymentVars,
  E2E_CORE_WORKER,
  e2eWorkflowRpcSecret,
  startCoreWorker,
} from "./coreWorker.ts";
import { startEmulator } from "./emulator.ts";

const ROOT = join(import.meta.dir, "../../..");
const CONVEX_DIR = join(ROOT, "packages/convex");
const STATE_PATH = stackStatePath(ROOT);
export const STACK_LOG_PATH = join(dirname(STATE_PATH), "stack.log");

/**
 * The backend the stack's clients use. With `teak-api`, teak-api also runs
 * (on the Core Worker's service binding) and answers at `urls.apiOrigin`:
 * the web app signs in and calls the app API there, and API, CLI and MCP
 * clients call it. Convex still runs beside it, for the account copy, the
 * E2E seeds and what teak-api doesn't serve until phase 13.
 *
 * With `routed`, teak-api runs as production's does: it takes writes only
 * for accounts its routing table puts on it, and every client calls the
 * Core Worker's edge proxy (`urls.apiOrigin`), which sends each account to
 * its backend. Accounts start on Convex; `scripts/dev/move-account.ts`
 * moves one.
 */
export type StackBackend = "convex" | "routed" | "teak-api";

export interface StackOptions {
  backend?: StackBackend;
  /**
   * Runs once the stack answers, before it is recorded as ready: the sign-in
   * and notes it returns are what `bun run dev --status` prints.
   */
  beforeReady?: (
    urls: StackUrls
  ) => Promise<Pick<StackState, "account" | "notes">>;
  echo: boolean;
  env?: NodeJS.ProcessEnv;
  ports: WorktreePorts;
  watch?: boolean;
}

export interface RunningStack {
  exited: Promise<void>;
  stop: () => Promise<void>;
  urls: StackUrls;
}

// A freshly pushed backend loads each module on its first call, which can
// outlast the 1s query limit on a busy machine. Load the modules the web app
// queries first, without auth; their answers don't matter.
const warmBackend = async (convexUrl: string) => {
  const client = new ConvexHttpClient(convexUrl);
  const calls = [
    () => client.query(api.auth.getAuthMode, {}),
    () => client.query(api.auth.getCardCreationStatus, {}),
    () => client.query(api.auth.getAuthUser, {}),
    () =>
      client.query(api.cards.searchCardsPaginated, {
        paginationOpts: { cursor: null, numItems: 1 },
      }),
  ];
  for (let round = 0; round < 2; round += 1) {
    await Promise.allSettled(calls.map((call) => call()));
  }
};

export const startStack = async (
  options: StackOptions
): Promise<RunningStack> => {
  const { ports } = options;
  const backend = options.backend ?? "convex";
  const runsTeakApi = backend !== "convex";
  const urls = stackUrls(ports);
  const busy: number[] = [];
  for (const port of [
    ports.web,
    ports.convex,
    ports.convexSite,
    ports.emulator,
    ports.emulatorUpstream,
    ports.coreWorker,
    ports.coreWorkerInspector,
    ...(runsTeakApi ? [ports.teakApi, ports.teakApiInspector] : []),
  ]) {
    if (await isPortInUse(port)) {
      busy.push(port);
    }
  }
  if (busy.length > 0) {
    throw new Error(
      `Port ${busy.join(", ")} is in use. If this checkout's stack is already running, stop it with \`bun run dev --stop\`.`
    );
  }

  mkdirSync(dirname(STATE_PATH), { recursive: true });
  const emulator = await startEmulator(ports);
  const env = options.env ?? localBackendEnv();
  const convex = spawn(
    "bunx",
    [
      "convex",
      "dev",
      "--local-cloud-port",
      String(ports.convex),
      "--local-site-port",
      String(ports.convexSite),
      "--typecheck",
      "disable",
      ...(options.watch ? [] : ["--once"]),
      "--codegen",
      "disable",
      "--start",
      "bun run --cwd ../../apps/web dev",
    ],
    {
      cwd: CONVEX_DIR,
      detached: true,
      env: {
        ...env,
        PORT: String(ports.web),
        // On a teak-api stack the web app signs in and calls the app API
        // there; the dev stack and the default E2E stack stay on Convex.
        ...emulatorWebEnv(
          ports,
          backend === "teak-api" ? teakApiOrigin(ports) : undefined
        ),
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const log = createWriteStream(STACK_LOG_PATH);
  const coreWorker = startCoreWorker(ports, log, env, { backend });
  let teakApi: RunningTeakApi | null = null;
  for (const stream of [convex.stdout, convex.stderr]) {
    stream?.pipe(log);
    if (options.echo) {
      stream?.pipe(process.stdout);
    }
  }

  const { save: saveState, state } = recordStartingStack(ROOT, {
    ...(options.watch ? { local: true } : {}),
    // From the start, so a second `--teak-api --detach` sees the same stack.
    ...(runsTeakApi ? { backend } : {}),
    groups: [convex.pid, coreWorker.child.pid].filter(
      (pid): pid is number => pid !== undefined
    ),
    pid: process.pid,
    mode: "e2e",
    ports,
    urls,
    logPath: STACK_LOG_PATH,
  });

  let stopping = false;
  const teakApiAbort = new AbortController();
  let stopped: Promise<void> | null = null;
  // Once only: a signal and a failed start can both ask. A teak-api start
  // still migrating ends without spawning it.
  const stop = () => {
    stopped ??= (async () => {
      stopping = true;
      teakApiAbort.abort();
      await Promise.all([
        stopGroup(convex),
        stopGroup(coreWorker.child),
        ...(teakApi ? [stopGroup(teakApi.child)] : []),
      ]);
      await emulator.close();
      rmSync(STATE_PATH, { force: true });
    })();
    return stopped;
  };
  const onSignal = (signal: NodeJS.Signals) => {
    stop().finally(() => process.exit(signal === "SIGINT" ? 130 : 143));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  // The stack ends when the backend its clients call exits: Convex, and
  // teak-api where it runs.
  let finish: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const backendExited = () => {
    if (!stopping) {
      finish();
    }
  };
  convex.once("exit", backendExited);

  try {
    if (runsTeakApi) {
      teakApi = await startTeakApi(
        ports,
        log,
        {
          coreWorker: E2E_CORE_WORKER,
          copySource: {
            convexSiteUrl: urls.apiOrigin,
            rpcSecret: e2eWorkflowRpcSecret(urls.apiOrigin),
          },
          files: {
            base: coreWorkerDeploymentVars(ports).FILES_BASE,
            signingSecret: coreWorkerDeploymentVars(ports).FILES_SIGNING_SECRET,
          },
          fresh: true,
          kind: "e2e",
          servesWrites: backend === "teak-api",
          signal: teakApiAbort.signal,
          workos: {
            apiBaseUrl: urls.emulatorOrigin,
            apiKey: EMULATOR_API_KEY,
            clientId: EMULATOR_CLIENT_ID,
          },
        },
        env
      );
      teakApi.child.once("exit", backendExited);
      state.groups.push(...(teakApi.child.pid ? [teakApi.child.pid] : []));
      saveState();
    }
    await waitFor(`${coreWorker.origin}/__health`, coreWorker.child, 180_000);
    if (teakApi) {
      await waitFor(`${teakApi.origin}/v1/healthz`, teakApi.child, 180_000);
    }
    await waitFor(`${urls.apiOrigin}/healthz`, convex, 180_000);
    await waitFor(urls.appOrigin, convex, 180_000);
    await warmBackend(urls.convexUrl);
    Object.assign(state, await options.beforeReady?.(urls));
    if (teakApi) {
      state.urls = {
        ...urls,
        // A routed stack's clients go through the edge, as in production.
        apiOrigin: backend === "routed" ? edgeApiUrl(ports) : teakApi.origin,
        teakApiOrigin: teakApi.origin,
      };
    }
  } catch (error) {
    await stop();
    throw error;
  }

  state.ready = true;
  saveState();
  return { exited, stop, urls: state.urls };
};

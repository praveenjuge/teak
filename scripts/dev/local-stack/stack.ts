import { spawn } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  recordStartingStack,
  type StackState,
  type StackUrls,
  stackStatePath,
  stopGroup,
  waitFor,
} from "../../lib/stack-state.ts";
import { runCommand } from "../proc.ts";
import { isPortInUse, type WorktreePorts } from "../worktree-env.ts";
import {
  devPublicOrigin,
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  emulatorWebEnv,
  stackUrls,
} from "./config.ts";
import {
  type BackendOptions,
  type CoreWorkerOptions,
  E2E_CORE_WORKER_OPTIONS,
  localWranglerEnv,
  type RunningCoreWorker,
  startCoreWorker,
  WRANGLER_REGISTRY,
} from "./coreWorker.ts";
import type { emulatorDevIdentity } from "./devAccount.ts";
import { startEmulator } from "./emulator.ts";

// The local stack, one per checkout: the WorkOS emulator, the Core Worker
// under `wrangler dev`, and the web app under Vite (its dev server for
// `bun run dev`; a production build under `vite preview` for E2E, which
// serves pages without compiling them on demand). Every client calls the
// Core Worker's API at `localhost:<port>/api`.

const ROOT = join(import.meta.dir, "../../..");
const WEB_DIR = join(ROOT, "apps/web");
const STATE_PATH = stackStatePath(ROOT);
export const STACK_LOG_PATH = join(dirname(STATE_PATH), "stack.log");

export interface StackOptions {
  /**
   * Runs once the stack answers, before it is recorded as ready: the sign-in
   * and notes it returns are what `bun run dev --status` prints.
   */
  beforeReady?: (
    urls: StackUrls
  ) => Promise<Pick<StackState, "account" | "notes">>;
  /** `bun run dev`'s pinned emulator user and key; unset for E2E. */
  devIdentity?: ReturnType<typeof emulatorDevIdentity>;
  echo: boolean;
  env?: NodeJS.ProcessEnv;
  /**
   * `dev` keeps D1, the vaults and the Core Worker's state between runs and
   * uses real services where it can; `e2e` starts empty, on fakes.
   */
  kind: "dev" | "e2e";
  ports: WorktreePorts;
}

export interface RunningStack {
  exited: Promise<void>;
  stop: () => Promise<void>;
  urls: StackUrls;
}

const succeeds = async (argv: string[], cwd: string, env: NodeJS.ProcessEnv) =>
  (await runCommand(argv, { cwd, env, timeoutMs: 60_000 }).catch(() => null))
    ?.exitCode === 0;

/**
 * Whether to run the Containers: Docker must run and run their linux/amd64
 * images natively. On Apple silicon that takes Rosetta (Docker Desktop's
 * default, `colima start --vz-rosetta`), which Docker doesn't report, so
 * `TEAK_DEV_CONTAINERS=1` turns them on there; under QEMU alone Bun crashes
 * in their build. `TEAK_DEV_CONTAINERS=0` turns them off anywhere.
 */
const runsContainers = async (workerDir: string, env: NodeJS.ProcessEnv) => {
  if (env.TEAK_DEV_CONTAINERS === "0") {
    return false;
  }
  const info = await runCommand(
    ["docker", "info", "--format", "{{.Architecture}}"],
    { cwd: workerDir, env, timeoutMs: 30_000 }
  ).catch(() => null);
  if (info?.exitCode !== 0) {
    return false;
  }
  return env.TEAK_DEV_CONTAINERS === "1" || info.stdout.trim() === "x86_64";
};

/**
 * What a dev Core Worker can use on this machine: the Containers where
 * Docker runs them (`runsContainers`), and remote Workers AI, Browser Run and Vectorize when
 * Wrangler is signed in (`wrangler auth token` answers).
 */
export const devCoreWorkerOptions = async (
  env: NodeJS.ProcessEnv
): Promise<CoreWorkerOptions> => {
  const workerDir = join(ROOT, "apps/core-worker");
  const [containers, remote] = await Promise.all([
    runsContainers(workerDir, env),
    // The same login the Core Worker's remote bindings will use.
    succeeds(
      ["bunx", "wrangler", "auth", "token"],
      workerDir,
      localWranglerEnv(env)
    ),
  ]);
  return { containers, kind: "dev", remote };
};

const servicesNote = (
  { containers, remote }: CoreWorkerOptions,
  containersFailed: boolean
) => {
  let containerNote =
    "the Containers are off (they need Docker; on Apple silicon, Rosetta and TEAK_DEV_CONTAINERS=1)";
  if (containers) {
    containerNote = "the link fetcher and media renderer run in Docker";
  } else if (containersFailed) {
    containerNote =
      "the Containers didn't build, so they are off (see .agents/.state/stack.log)";
  }
  return `${
    remote
      ? "Workers AI, Browser Run and the dev Vectorize index are remote"
      : "Workers AI and Vectorize are fakes (run `bunx wrangler login` for the real ones)"
  }; ${containerNote}.`;
};

/**
 * The web Worker's `local` environment (apps/web/wrangler.jsonc), whose
 * `CORE_WORKER` binding finds this stack's Core Worker in this checkout's
 * dev registry.
 */
const LOCAL_WEB_WORKER_ENV = {
  CLOUDFLARE_ENV: "local",
  // Miniflare's name for the registry Wrangler calls WRANGLER_REGISTRY_PATH.
  CLOUDFLARE_DEV_REGISTRY_PATH: WRANGLER_REGISTRY,
};

/** What an E2E web build was made with, beside it in `apps/web/dist`. */
const E2E_BUILD_STAMP = join(WEB_DIR, "dist/.e2e-build.json");

/**
 * The Cloudflare plugin's redirect to the built Worker's config, which
 * `vite preview` reads. The build writes it outside `dist`.
 */
const E2E_PREVIEW_CONFIG = join(WEB_DIR, ".wrangler/deploy/config.json");

/**
 * Whether an E2E build can be served as it is: CI asked
 * (`TEAK_E2E_WEB_PREBUILT=1`, after restoring a build cached for the same
 * sources), its stamp says it was made with these settings, and the preview's
 * config redirect is there too. A checkout's own dist may be older than its
 * code, so outside CI it is always rebuilt.
 */
export const isReusableE2eBuild = (
  vars: Record<string, string>,
  env: NodeJS.ProcessEnv,
  build: { stamp: string | null; hasPreviewConfig: boolean }
): boolean =>
  env.TEAK_E2E_WEB_PREBUILT === "1" &&
  build.hasPreviewConfig &&
  build.stamp === JSON.stringify(vars);

const readE2eBuildStamp = (): string | null => {
  try {
    return readFileSync(E2E_BUILD_STAMP, "utf8");
  } catch {
    return null;
  }
};

/**
 * Builds the web app for the E2E stack, with the stack's URLs inlined, into
 * `apps/web/dist`, which `vite preview` serves. It is a development build, as
 * the dev server's is: sign-in takes a plain-HTTP callback only outside
 * production. The preview Worker reads its settings (the emulator's WorkOS
 * client and the callback) from `dist/server/.dev.vars`. With
 * `TEAK_E2E_WEB_PREBUILT=1`, a build already made with the same settings is
 * served as it is (`isReusableE2eBuild`).
 */
export const buildWebForE2e = async (
  ports: WorktreePorts,
  env: NodeJS.ProcessEnv
) => {
  const webVars = emulatorWebEnv(ports);
  // Not CLOUDFLARE_INCLUDE_PROCESS_ENV: with it the Cloudflare plugin writes
  // the whole environment into dist/server/.dev.vars.
  const { CLOUDFLARE_INCLUDE_PROCESS_ENV: _, ...buildVars } = webVars;
  if (
    isReusableE2eBuild(buildVars, env, {
      stamp: readE2eBuildStamp(),
      hasPreviewConfig: existsSync(E2E_PREVIEW_CONFIG),
    })
  ) {
    return;
  }
  rmSync(E2E_BUILD_STAMP, { force: true });
  const build = await runCommand(["bunx", "vite", "build"], {
    cwd: WEB_DIR,
    env: {
      ...env,
      ...buildVars,
      ...LOCAL_WEB_WORKER_ENV,
      NODE_ENV: "development",
    },
    timeoutMs: 300_000,
  });
  if (build.exitCode !== 0) {
    throw new Error(
      `The web app's build failed:\n${build.stderr || build.stdout}`
    );
  }
  const serverVars = Object.entries(buildVars).map(
    ([name, value]) => `${name}=${JSON.stringify(value)}`
  );
  writeFileSync(
    join(WEB_DIR, "dist/server/.dev.vars"),
    `${serverVars.join("\n")}\n`
  );
  writeFileSync(E2E_BUILD_STAMP, JSON.stringify(buildVars));
};

export const startStack = async (
  options: StackOptions
): Promise<RunningStack> => {
  const { ports } = options;
  const env = options.env ?? process.env;
  // Only `bun run dev` serves a public origin; E2E stays on localhost.
  const publicOrigin =
    options.kind === "dev"
      ? devPublicOrigin(env.TEAK_DEV_PUBLIC_URL)
      : undefined;
  const urls = stackUrls(ports, publicOrigin);
  const busy: number[] = [];
  for (const port of [
    ports.web,
    ports.emulator,
    ports.emulatorUpstream,
    ports.coreWorker,
    ports.coreWorkerInspector,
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
  const coreWorkerOptions =
    options.kind === "dev"
      ? await devCoreWorkerOptions(env)
      : { ...E2E_CORE_WORKER_OPTIONS };
  const webEnv = {
    ...env,
    PORT: String(ports.web),
    ...emulatorWebEnv(ports, publicOrigin),
    ...LOCAL_WEB_WORKER_ENV,
  };
  const webBuild =
    options.kind === "e2e" ? buildWebForE2e(ports, env) : Promise.resolve();
  const emulator = await startEmulator(
    ports,
    options.devIdentity,
    publicOrigin
  );
  const log = createWriteStream(STACK_LOG_PATH);
  await webBuild.catch(async (error: unknown) => {
    await emulator.close();
    throw error;
  });
  const web = spawn(
    "bunx",
    options.kind === "e2e"
      ? ["vite", "preview", "--port", String(ports.web), "--strictPort"]
      : ["vite", "dev"],
    {
      cwd: WEB_DIR,
      detached: true,
      env: webEnv,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const startAbort = new AbortController();
  const backend: BackendOptions = {
    appOrigin: urls.appOrigin,
    ...(publicOrigin ? { filesBase: publicOrigin } : {}),
    signal: startAbort.signal,
    workos: {
      apiBaseUrl: urls.emulatorOrigin,
      apiKey: EMULATOR_API_KEY,
      clientId: EMULATOR_CLIENT_ID,
    },
  };
  let coreWorker: RunningCoreWorker | null = null;
  for (const stream of [web.stdout, web.stderr]) {
    stream?.pipe(log, { end: false });
    if (options.echo) {
      stream?.pipe(process.stdout);
    }
  }

  const { save: saveState, state } = recordStartingStack(ROOT, {
    groups: [web.pid].filter((pid): pid is number => pid !== undefined),
    pid: process.pid,
    mode: options.kind,
    ports,
    urls,
    logPath: STACK_LOG_PATH,
  });

  let stopping = false;
  let containersFailed = false;
  let stopped: Promise<void> | null = null;
  // Once only: a signal and a failed start can both ask. A Core Worker start
  // still migrating ends without spawning it.
  const stop = () => {
    stopped ??= (async () => {
      stopping = true;
      startAbort.abort();
      await Promise.all([
        stopGroup(web),
        ...(coreWorker ? [stopGroup(coreWorker.child)] : []),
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
  // The stack ends when the web app or the Core Worker exits.
  let finish: () => void = () => undefined;
  const exited = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const memberExited = () => {
    if (!stopping) {
      finish();
    }
  };
  web.once("exit", memberExited);

  const startWorker = async () => {
    const started = await startCoreWorker(
      ports,
      log,
      coreWorkerOptions,
      backend,
      env
    );
    state.groups.push(...(started.child.pid ? [started.child.pid] : []));
    saveState();
    return started;
  };

  try {
    coreWorker = await startWorker();
    // A first dev run with Docker builds both Container images first. Where
    // they don't build in time (a Docker that can't run linux/amd64 images,
    // say), the Core Worker runs again without them.
    try {
      await waitFor(
        `${coreWorker.origin}/__health`,
        coreWorker.child,
        coreWorkerOptions.containers ? 600_000 : 180_000
      );
    } catch (error) {
      if (!coreWorkerOptions.containers) {
        throw error;
      }
      // A build that crashed can leave Docker waiting; stop it either way.
      await stopGroup(coreWorker.child);
      log.write(
        "\nThe Containers didn't build; starting the Core Worker without them.\n"
      );
      coreWorkerOptions.containers = false;
      containersFailed = true;
      coreWorker = await startWorker();
      await waitFor(`${coreWorker.origin}/__health`, coreWorker.child, 180_000);
    }
    coreWorker.child.once("exit", memberExited);
    await waitFor(`${urls.apiOrigin}/v1/healthz`, coreWorker.child, 180_000);
    await waitFor(urls.appOrigin, web, 180_000);
    const ready = await options.beforeReady?.(urls);
    Object.assign(state, ready, {
      notes: [
        ...(ready?.notes ?? []),
        ...(options.kind === "dev"
          ? [servicesNote(coreWorkerOptions, containersFailed)]
          : []),
      ],
    });
  } catch (error) {
    await stop();
    throw error;
  }

  state.ready = true;
  saveState();
  return { exited, stop, urls: state.urls };
};

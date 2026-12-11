import { join } from "node:path";
import {
  Context,
  Data,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Scope,
} from "effect";
import { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  recordStartingStack,
  type StackState,
  type StackUrls,
  stackStatePath,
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
import { devToolsRelay } from "./devtools.ts";
import { startEmulator } from "./emulator.ts";
import { StackLog } from "./stackLog.ts";

const ROOT = join(import.meta.dir, "../../..");
const WEB_DIR = join(ROOT, "apps/web");
const STATE_PATH = stackStatePath(ROOT);
export const STACK_LOG_PATH = join(ROOT, ".agents/.state/stack.log");

type Env = Record<string, string | undefined>;

/** Why the stack didn't come up; the stack log has the members' output. */
export class StackStartFailed extends Data.TaggedError("StackStartFailed")<{
  readonly message: string;
}> {}

export interface StackOptions<E = never, R = never> {
  /** Runs once every member answers, before the stack is marked ready. */
  beforeReady?: (
    urls: StackUrls
  ) => Effect.Effect<Pick<StackState, "account" | "notes">, E, R>;
  devIdentity?: ReturnType<typeof emulatorDevIdentity>;
  echo: boolean;
  env?: Env;
  kind: "dev" | "e2e";
  ports: WorktreePorts;
}

export interface RunningStack {
  /** Completes when the web app or the Core Worker exits on its own. */
  exited: Effect.Effect<void>;
  urls: StackUrls;
}

const succeeds = (argv: string[], cwd: string, env: Env) =>
  runCommand(argv, { cwd, env, timeoutMs: 60_000 }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.orElseSucceed(() => false)
  );

/**
 * Whether to run the Containers: Docker must run and run their linux/amd64
 * images natively. On Apple silicon that takes Rosetta (Docker Desktop's
 * default, `colima start --vz-rosetta`), which Docker doesn't report, so
 * `TEAK_DEV_CONTAINERS=1` turns them on there; under QEMU alone Bun crashes
 * in their build. `TEAK_DEV_CONTAINERS=0` turns them off anywhere.
 */
const runsContainers = Effect.fnUntraced(function* (
  workerDir: string,
  env: Env
) {
  if (env.TEAK_DEV_CONTAINERS === "0") {
    return false;
  }
  const info = yield* runCommand(
    ["docker", "info", "--format", "{{.Architecture}}"],
    { cwd: workerDir, env, timeoutMs: 30_000 }
  ).pipe(Effect.option);
  if (Option.isNone(info) || info.value.exitCode !== 0) {
    return false;
  }
  return (
    env.TEAK_DEV_CONTAINERS === "1" || info.value.stdout.trim() === "x86_64"
  );
});

export const devCoreWorkerOptions = Effect.fn("devCoreWorkerOptions")(
  function* (env: Env) {
    const workerDir = join(ROOT, "apps/core-worker");
    const [containers, remote] = yield* Effect.all(
      [
        runsContainers(workerDir, env),
        // The same login the Core Worker's remote bindings will use.
        succeeds(
          ["bunx", "wrangler", "auth", "token"],
          workerDir,
          localWranglerEnv(env)
        ),
      ],
      { concurrency: "unbounded" }
    );
    return { containers, kind: "dev", remote } satisfies CoreWorkerOptions;
  }
);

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

const LOCAL_WEB_WORKER_ENV = {
  // Miniflare's name for the registry Wrangler calls WRANGLER_REGISTRY_PATH.
  CLOUDFLARE_DEV_REGISTRY_PATH: WRANGLER_REGISTRY,
};

/** The Cloudflare plugin's Build Output, which `vite preview` serves. */
const WEB_BUILD_OUTPUT = join(WEB_DIR, ".cloudflare/output");

/** What an E2E web build was made with, inside its Build Output. */
const E2E_BUILD_STAMP = join(WEB_BUILD_OUTPUT, ".e2e-build.json");

export const isReusableE2eBuild = (
  vars: Record<string, string>,
  env: Env,
  stamp: string | null
): boolean =>
  env.TEAK_E2E_WEB_PREBUILT === "1" && stamp === JSON.stringify(vars);

const readE2eBuildStamp = FileSystem.FileSystem.pipe(
  Effect.flatMap((fs) => fs.readFileString(E2E_BUILD_STAMP)),
  Effect.option,
  Effect.map(Option.getOrNull)
);

export const buildWebForE2e = Effect.fn("buildWebForE2e")(function* (
  ports: WorktreePorts,
  env: Env
) {
  const fs = yield* FileSystem.FileSystem;
  const buildVars = emulatorWebEnv(ports);
  if (isReusableE2eBuild(buildVars, env, yield* readE2eBuildStamp)) {
    return;
  }
  yield* fs.remove(E2E_BUILD_STAMP, { force: true });
  const build = yield* runCommand(
    ["bunx", "vite", "build", "--mode", "development"],
    {
      cwd: WEB_DIR,
      env: {
        ...env,
        ...buildVars,
        ...LOCAL_WEB_WORKER_ENV,
        NODE_ENV: "development",
      },
      timeoutMs: 300_000,
    }
  );
  if (build.exitCode !== 0) {
    return yield* new StackStartFailed({
      message: `The web app's build failed:\n${build.stderr || build.stdout}`,
    });
  }
  yield* fs.writeFileString(E2E_BUILD_STAMP, JSON.stringify(buildVars));
});

class NotUpYet extends Data.TaggedError("NotUpYet") {}

/**
 * Polls `url` once a second until it answers 2xx. Fails when `member` exits
 * first, when it keeps refusing (15 4xx answers in a row), or after
 * `timeoutMs`. The web app redirects to sign-in, so redirects are followed and
 * the final page must succeed. Only the stack's own loopback URLs are polled.
 */
const waitFor = Effect.fnUntraced(function* (
  url: string,
  member: ChildProcessSpawner.ChildProcessHandle,
  timeoutMs: number
) {
  const client = yield* HttpClient.HttpClient;
  let refusals = 0;
  const attempt = Effect.gen(function* () {
    const answer = yield* client.get(url).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.text, (body) => ({ body, status: response.status }))
      ),
      Effect.option
    );
    if (Option.isNone(answer)) {
      return yield* new NotUpYet();
    }
    const { body, status } = answer.value;
    if (status >= 200 && status < 300) {
      return;
    }
    refusals = status < 500 ? refusals + 1 : 0;
    if (refusals >= 15) {
      return yield* new StackStartFailed({
        message: `${url} keeps answering ${status}: ${body.slice(0, 200).trim()}`,
      });
    }
    return yield* new NotUpYet();
  });
  const memberExit = member.exitCode.pipe(
    Effect.ignore,
    Effect.andThen(
      new StackStartFailed({
        message: `The stack exited before ${url} came up`,
      })
    )
  );
  yield* attempt.pipe(
    Effect.retry({
      schedule: Schedule.spaced("1 second"),
      while: (error) => error._tag === "NotUpYet",
    }),
    Effect.catchTag("NotUpYet", () => Effect.void),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new StackStartFailed({
            message: `${url} did not come up within ${timeoutMs / 1000}s`,
          })
        ),
    }),
    Effect.raceFirst(memberExit)
  );
});

const busyPorts = (ports: WorktreePorts) =>
  Effect.filter(
    [
      ports.web,
      ports.emulator,
      ports.emulatorUpstream,
      ports.coreWorker,
      ports.coreWorkerInspector,
    ],
    isPortInUse,
    { concurrency: "unbounded" }
  );

/**
 * Starts the stack (the WorkOS emulator, the Core Worker and the web app)
 * and records it in .agents/.state/stack.json. It runs until the scope closes,
 * which stops every member and removes the record.
 */
export const startStack = Effect.fn("startStack")(function* <E, R>(
  options: StackOptions<E, R>
) {
  const fs = yield* FileSystem.FileSystem;
  const { ports } = options;
  const env = options.env ?? process.env;
  // Only `bun run dev` serves a public origin; E2E stays on localhost.
  const publicOrigin =
    options.kind === "dev"
      ? devPublicOrigin(env.TEAK_DEV_PUBLIC_URL)
      : undefined;
  const urls = stackUrls(ports, publicOrigin);
  const busy = yield* busyPorts(ports);
  if (busy.length > 0) {
    return yield* new StackStartFailed({
      message: `Port ${busy.join(", ")} is in use. If this checkout's stack is already running, stop it with \`bun run dev --stop\`.`,
    });
  }

  yield* fs.makeDirectory(join(ROOT, ".agents/.state"), { recursive: true });
  // Closed last, so the record outlives every member it names.
  yield* Effect.addFinalizer(() =>
    fs.remove(STATE_PATH, { force: true }).pipe(Effect.ignore)
  );
  const coreWorkerOptions: CoreWorkerOptions =
    options.kind === "dev"
      ? yield* devCoreWorkerOptions(env)
      : { ...E2E_CORE_WORKER_OPTIONS };
  const webBuild = yield* (
    options.kind === "e2e" ? buildWebForE2e(ports, env) : Effect.void
  ).pipe(Effect.forkScoped);
  yield* startEmulator(ports, options.devIdentity, publicOrigin);
  const logContext = yield* Layer.build(
    StackLog.layer(STACK_LOG_PATH, { echo: options.echo })
  );
  const log = Context.get(logContext, StackLog);
  yield* Fiber.join(webBuild);
  // Effect DevTools (on in `bun run dev` unless TEAK_DEVTOOLS=0). A public
  // origin's visitors have no relay, so the web app streams only on localhost.
  const devTools =
    options.kind === "dev" ? yield* devToolsRelay(env) : undefined;

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const web = yield* spawner.spawn(
    ChildProcess.make(
      "bunx",
      options.kind === "e2e"
        ? ["vite", "preview", "--port", String(ports.web), "--strictPort"]
        : ["vite", "dev"],
      {
        cwd: WEB_DIR,
        detached: true,
        env: {
          ...env,
          PORT: String(ports.web),
          ...emulatorWebEnv(ports, publicOrigin),
          ...LOCAL_WEB_WORKER_ENV,
          ...(devTools && !publicOrigin
            ? { VITE_PUBLIC_DEVTOOLS_URL: devTools }
            : {}),
        },
        extendEnv: false,
        killSignal: "SIGINT",
        forceKillAfter: "15 seconds",
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }
    )
  );
  yield* log.follow(web.all);

  const { save: saveState, state } = recordStartingStack(ROOT, {
    groups: [web.pid],
    pid: process.pid,
    mode: options.kind,
    ports,
    urls,
    logPath: STACK_LOG_PATH,
  });

  const backend: BackendOptions = {
    appOrigin: urls.appOrigin,
    ...(devTools ? { devTools } : {}),
    ...(publicOrigin ? { filesBase: publicOrigin } : {}),
    workos: {
      apiBaseUrl: urls.emulatorOrigin,
      apiKey: EMULATOR_API_KEY,
      clientId: EMULATOR_CLIENT_ID,
    },
  };
  const scope = yield* Effect.scope;
  // Each Core Worker runs in its own scope, so a failed start can stop it
  // and run another.
  const startWorker = Effect.fnUntraced(function* () {
    const workerScope = yield* Scope.fork(scope, "sequential");
    const started = yield* startCoreWorker(
      ports,
      coreWorkerOptions,
      backend,
      env
    ).pipe(Scope.provide(workerScope), Effect.provideContext(logContext));
    state.groups.push(started.handle.pid);
    saveState();
    return { ...started, scope: workerScope };
  });

  let containersFailed = false;
  let coreWorker: RunningCoreWorker & { scope: Scope.Closeable } =
    yield* startWorker();
  // A first dev run with Docker builds both Container images first. Where
  // they don't build in time (a Docker that can't run linux/amd64 images,
  // say), the Core Worker runs again without them.
  const firstHealth = yield* waitFor(
    `${coreWorker.origin}/__health`,
    coreWorker.handle,
    coreWorkerOptions.containers ? 600_000 : 180_000
  ).pipe(Effect.exit);
  if (Exit.isFailure(firstHealth)) {
    if (!coreWorkerOptions.containers) {
      return yield* Effect.failCause(firstHealth.cause);
    }
    // A build that crashed can leave Docker waiting; stop it either way.
    yield* Scope.close(coreWorker.scope, Exit.void);
    yield* log.write(
      "\nThe Containers didn't build; starting the Core Worker without them.\n"
    );
    coreWorkerOptions.containers = false;
    containersFailed = true;
    coreWorker = yield* startWorker();
    yield* waitFor(`${coreWorker.origin}/__health`, coreWorker.handle, 180_000);
  }
  yield* waitFor(`${urls.apiOrigin}/v1/healthz`, coreWorker.handle, 180_000);
  yield* waitFor(urls.appOrigin, web, 180_000);
  const ready = options.beforeReady
    ? yield* options.beforeReady(urls)
    : undefined;
  Object.assign(state, ready, {
    notes: [
      ...(ready?.notes ?? []),
      ...(options.kind === "dev"
        ? [servicesNote(coreWorkerOptions, containersFailed)]
        : []),
      ...(devTools
        ? [
            "Effect spans stream to the Effect DevTools panel (VS Code's Effect extension) while it's open; TEAK_DEVTOOLS=0 turns this off.",
          ]
        : []),
    ],
  });
  state.ready = true;
  saveState();
  return {
    exited: Effect.raceFirst(
      Effect.ignore(web.exitCode),
      Effect.ignore(coreWorker.handle.exitCode)
    ),
    urls: state.urls,
  } satisfies RunningStack;
});

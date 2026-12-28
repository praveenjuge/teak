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
  type BackendOptions,
  type BackendWorkerOptions,
  E2E_BACKEND_WORKER_OPTIONS,
  localWranglerEnv,
  type RunningBackendWorker,
  startBackendWorker,
  WRANGLER_REGISTRY,
} from "./backendWorker.ts";
import {
  devPublicOrigin,
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  emulatorWebEnv,
  stackUrls,
} from "./config.ts";
import type { emulatorDevIdentity } from "./devAccount.ts";
import { devToolsRelay } from "./devtools.ts";
import { startEmulator } from "./emulator.ts";
import { StackLog } from "./stackLog.ts";

const ROOT = join(import.meta.dir, "../../..");
const WEB_DIR = join(ROOT, "apps/web");
const STATE_PATH = stackStatePath(ROOT);
export const STACK_LOG_PATH = join(ROOT, ".agents/.state/stack.log");

type Env = Record<string, string | undefined>;

export class StackStartFailed extends Data.TaggedError("StackStartFailed")<{
  readonly message: string;
}> {}

export interface StackOptions<E = never, R = never> {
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

export const devBackendWorkerOptions = Effect.fn("devBackendWorkerOptions")(
  function* (env: Env) {
    const workerDir = join(ROOT, "apps/backend");
    const [containers, remote] = yield* Effect.all(
      [
        runsContainers(workerDir, env),
        succeeds(
          ["bunx", "wrangler", "auth", "token"],
          workerDir,
          localWranglerEnv(env)
        ),
      ],
      { concurrency: "unbounded" }
    );
    return { containers, kind: "dev", remote } satisfies BackendWorkerOptions;
  }
);

const servicesNote = (
  { containers, remote }: BackendWorkerOptions,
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

const WEB_BUILD_OUTPUT = join(WEB_DIR, ".cloudflare/output");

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
      ports.backendWorker,
      ports.backendWorkerInspector,
    ],
    isPortInUse,
    { concurrency: "unbounded" }
  );

/**
 * Starts the stack (the WorkOS emulator, the backend and the web app)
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
      ? yield* Effect.fromResult(devPublicOrigin(env.TEAK_DEV_PUBLIC_URL))
      : undefined;
  const urls = stackUrls(ports, publicOrigin);
  const busy = yield* busyPorts(ports);
  if (busy.length > 0) {
    return yield* new StackStartFailed({
      message: `Port ${busy.join(", ")} is in use. If this checkout's stack is already running, stop it with \`bun run dev --stop\`.`,
    });
  }

  yield* fs.makeDirectory(join(ROOT, ".agents/.state"), { recursive: true });
  yield* Effect.addFinalizer(() =>
    fs.remove(STATE_PATH, { force: true }).pipe(Effect.ignore)
  );
  const backendWorkerOptions: BackendWorkerOptions =
    options.kind === "dev"
      ? yield* devBackendWorkerOptions(env)
      : { ...E2E_BACKEND_WORKER_OPTIONS };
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
  const startWorker = Effect.fnUntraced(function* () {
    const workerScope = yield* Scope.fork(scope, "sequential");
    const started = yield* startBackendWorker(
      ports,
      backendWorkerOptions,
      backend,
      env
    ).pipe(Scope.provide(workerScope), Effect.provideContext(logContext));
    state.groups.push(started.handle.pid);
    saveState();
    return { ...started, scope: workerScope };
  });

  let containersFailed = false;
  let backendWorker: RunningBackendWorker & { scope: Scope.Closeable } =
    yield* startWorker();
  // A first dev run with Docker builds both Container images first. Where
  // they don't build in time (a Docker that can't run linux/amd64 images,
  // say), the backend runs again without them.
  const firstHealth = yield* waitFor(
    `${backendWorker.origin}/__health`,
    backendWorker.handle,
    backendWorkerOptions.containers ? 600_000 : 180_000
  ).pipe(Effect.exit);
  if (Exit.isFailure(firstHealth)) {
    if (!backendWorkerOptions.containers) {
      return yield* Effect.failCause(firstHealth.cause);
    }
    // A build that crashed can leave Docker waiting; stop it either way.
    yield* Scope.close(backendWorker.scope, Exit.void);
    yield* log.write(
      "\nThe Containers didn't build; starting the backend without them.\n"
    );
    backendWorkerOptions.containers = false;
    containersFailed = true;
    backendWorker = yield* startWorker();
    yield* waitFor(
      `${backendWorker.origin}/__health`,
      backendWorker.handle,
      180_000
    );
  }
  yield* waitFor(`${urls.apiOrigin}/v1/healthz`, backendWorker.handle, 180_000);
  yield* waitFor(urls.appOrigin, web, 180_000);
  const ready = options.beforeReady
    ? yield* options.beforeReady(urls)
    : undefined;
  Object.assign(state, ready, {
    notes: [
      ...(ready?.notes ?? []),
      ...(options.kind === "dev"
        ? [servicesNote(backendWorkerOptions, containersFailed)]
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
      Effect.ignore(backendWorker.handle.exitCode)
    ),
    urls: state.urls,
  } satisfies RunningStack;
});

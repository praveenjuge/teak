/**
 * The size budget: measures what a first visit to the web app downloads and
 * how big the backend Worker is, and fails when a size grows past its limit
 * in size-budget.json. Limits only go down: when a change makes something
 * smaller, lock the win in with `--update` so it can't slip back.
 *
 *   bun scripts/ci/size-budget.ts            check (build the web app first)
 *   bun scripts/ci/size-budget.ts --update   lower the limits to today's sizes
 *   bun scripts/ci/size-budget.ts --only web       skip the backend dry-run
 *   bun scripts/ci/size-budget.ts --only backend   skip the web build output
 *
 * What it measures:
 * - webJs: gzip bytes of the JS the library page starts with
 *   (`FIRST_LOAD_MODULES` and all they import), each file once.
 * - webCss: gzip bytes of the stylesheet every page links and of any
 *   the library's views import.
 * - font: bytes of the upright Latin font files that stylesheet loads (an
 *   `@font-face` with no `font-style: italic`, whose `unicode-range`, if any,
 *   covers "A"). Italic faces and other scripts load only when a page uses them.
 * - backend: the gzip upload size `wrangler deploy --dry-run` reports for
 *   apps/backend, the number Cloudflare's Worker size limit counts.
 * - backendStartup: how long apps/backend takes to load, from `wrangler
 *   check startup`, as a multiple of a fixed small Worker's load on the same
 *   machine (`STARTUP_REFERENCE`). Every cold start pays it. Milliseconds alone
 *   say more about the machine: CI's runners took 115 to 207 ms for nearly the
 *   same code. `--update` leaves this limit.
 */
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Console, Effect, FileSystem, Result, Schema } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Actions, exec, summary } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
export const BUDGET_PATH = "scripts/ci/size-budget.json";
const WEB_OUTPUT = "apps/web/.cloudflare/output";
const WEB_ASSETS = "v1/workers/default/assets";
const BACKEND_WORKER = "apps/backend";

/** The app's start and the library page: a signed-in first visit's code. */
export const FIRST_LOAD_MODULES = [
  "src/client.ts",
  "src/screens/LibraryScreen.ts",
] as const;

/** Room above today's size a new limit leaves, so noise doesn't fail CI. */
export const HEADROOM = 0.01;
/** How far under its limit a size can drift before CI suggests `--update`. */
export const LOCK_IN_AT = 0.02;

export const METRICS = ["webJs", "webCss", "font", "backend"] as const;
export type Metric = (typeof METRICS)[number];
export type Sizes = Partial<Record<Metric, number>>;

const LABELS: Record<Metric, string> = {
  webJs: "Web first-load JS (gzip)",
  webCss: "Web first-load CSS (gzip)",
  font: "Web first-load font",
  backend: "Backend Worker upload (gzip)",
};

const Budget = Schema.Struct({
  webJs: Schema.Number,
  webCss: Schema.Number,
  font: Schema.Number,
  backend: Schema.Number,
  backendStartup: Schema.Number,
});
export type Budget = typeof Budget.Type;

const gzipBytes = (bytes: Uint8Array): number => gzipSync(bytes).byteLength;

export const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

/** What the web build writes about its browser files (clientFilesPlugin.ts). */
const ClientFiles = Schema.Struct({
  modules: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  styles: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});
export type ClientFiles = typeof ClientFiles.Type;

/** The built files of `modules` and all they import, each once, in order. */
export const firstLoadFiles = (
  { modules: built }: Pick<ClientFiles, "modules">,
  modules: readonly string[]
): Result.Result<string[], ScriptFailure> => {
  const files = new Set<string>();
  for (const name of modules) {
    const own = built[name];
    if (!own) {
      return Result.fail(
        new ScriptFailure({ message: `The build has no chunk for ${name}.` })
      );
    }
    for (const file of own) {
      files.add(file);
    }
  }
  return Result.succeed([...files]);
};

/** The app's stylesheet, `globals.css`; other sheets come with their views. */
const PAGE_STYLESHEET = /^globals-[\w-]+\.css$/u;

const coversLatinA = (unicodeRange: string | undefined): boolean =>
  unicodeRange === undefined ||
  unicodeRange.split(",").some((part) => {
    const range = part.trim().replace(/^U\+/iu, "");
    if (range.includes("?")) {
      const low = Number.parseInt(range.replaceAll("?", "0"), 16);
      const high = Number.parseInt(range.replaceAll("?", "F"), 16);
      return low <= 0x41 && high >= 0x41;
    }
    const [low = "", high = low] = range.split("-");
    return (
      Number.parseInt(low, 16) <= 0x41 && Number.parseInt(high, 16) >= 0x41
    );
  });

/**
 * The font files a stylesheet's upright, Latin `@font-face` rules load, as
 * file names (the first `url()` of each rule; browsers take the first format
 * they support, and every face here is woff2).
 */
export const uprightLatinFonts = (css: string): string[] => {
  const fonts = new Set<string>();
  for (const match of css.matchAll(/@font-face\s*\{([^}]*)\}/gu)) {
    const rule = match[1] as string;
    if (/font-style\s*:\s*(italic|oblique)/iu.test(rule)) {
      continue;
    }
    const range = /unicode-range\s*:\s*([^;]+)/iu.exec(rule)?.[1];
    if (!coversLatinA(range)) {
      continue;
    }
    const url = /url\(\s*["']?([^"')]+)["']?\s*\)/u.exec(rule)?.[1];
    const name = url?.split("/").pop();
    if (name) {
      fonts.add(name);
    }
  }
  return [...fonts];
};

/** The gzip KiB from wrangler's "Total Upload: … KiB / gzip: … KiB" line. */
export const wranglerGzipBytes = (
  output: string
): Result.Result<number, ScriptFailure> =>
  Result.fromNullishOr(
    /Total Upload:.*gzip:\s*([\d.]+)\s*KiB/u.exec(output),
    () =>
      new ScriptFailure({ message: "wrangler printed no Total Upload line." })
  ).pipe(Result.map(([, kib]) => Math.round(Number(kib) * 1024)));

const STARTUP_RUNS = 3;

/**
 * The Worker the backend's start is compared with. It does the same fixed work
 * while loading (closures, objects, strings, JSON), so it takes longer on a
 * slower machine, as the backend does. Changing it changes what
 * `backendStartup` means: set that limit again if you do.
 */
export const STARTUP_REFERENCE = `const seen = [];
for (let round = 0; round < 400; round += 1) {
  const fields = {};
  for (let index = 0; index < 250; index += 1) {
    const name = "field" + round + "_" + index;
    fields[name] = {
      name,
      check: (value) => value === name,
      parts: name.split("_").map((part) => part.toUpperCase()),
    };
  }
  seen.push(Object.keys(JSON.parse(JSON.stringify(fields))).length);
}
export default { fetch: () => new Response(String(seen.length)) };
`;

/** The load times, in milliseconds on this machine. */
export interface Startup {
  readonly backendMs: number;
  readonly referenceMs: number;
}

const timesReference = ({ backendMs, referenceMs }: Startup): number =>
  backendMs / referenceMs;

/** One line about the start, for the log and the job's summary. */
export const startupLine = (
  startup: Startup,
  limit: number | undefined
): string =>
  `Backend Worker start: ${startup.backendMs.toFixed(0)} ms, ${timesReference(startup).toFixed(2)} times the reference Worker's ${startup.referenceMs.toFixed(0)} ms, limit ${limit ?? "-"} times`;

/** The milliseconds from wrangler's "Active: … ms" startup profile line. */
export const wranglerStartupMs = (
  output: string
): Result.Result<number, ScriptFailure> =>
  Result.fromNullishOr(
    /Active:\s*([\d.]+)\s*ms/u.exec(output),
    () => new ScriptFailure({ message: "wrangler printed no Active line." })
  ).pipe(Result.map(([, ms]) => Number(ms)));

/** What to say when the start takes longer than its limit, if it does. */
export const slowStart = (
  startup: Startup,
  limit: number | undefined
): string | undefined =>
  limit !== undefined && timesReference(startup) > limit
    ? [
        "",
        `${startupLine(startup, limit)}. Every cold start pays this.`,
        "Find what grew: cd apps/backend && bunx wrangler check startup --args=--containers-rollout=none",
        "Then make it on first use instead of while the module loads.",
      ].join("\n")
    : undefined;

const measureWeb = Effect.fn("sizeBudget.web")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const output = join(root, WEB_OUTPUT);
  const listPath = join(output, "client-files.json");
  if (!(yield* fs.exists(listPath))) {
    return yield* new ScriptFailure({
      message: `No web build at ${WEB_OUTPUT}. Build it first: cd apps/web && bun run build (or --only backend).`,
    });
  }
  const built = yield* fs
    .readFileString(listPath)
    .pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(ClientFiles))
      )
    );
  const files = yield* Effect.fromResult(
    firstLoadFiles(built, FIRST_LOAD_MODULES)
  );
  const asset = (path: string) => join(output, WEB_ASSETS, path);

  let webJs = 0;
  for (const path of files) {
    webJs += gzipBytes(yield* fs.readFile(asset(path)));
  }

  const stylesheets = (yield* fs.readDirectory(asset("/app/assets"))).filter(
    (name) => PAGE_STYLESHEET.test(name)
  );
  if (stylesheets.length !== 1) {
    return yield* new ScriptFailure({
      message: `Expected one globals-*.css in the build, found ${stylesheets.length}.`,
    });
  }
  let webCss = 0;
  const fonts = new Set<string>();
  const views = FIRST_LOAD_MODULES.flatMap((name) => built.styles[name] ?? []);
  for (const sheet of new Set([
    ...stylesheets.map((name) => `/app/assets/${name}`),
    ...views,
  ])) {
    const bytes = yield* fs.readFile(asset(sheet));
    webCss += gzipBytes(bytes);
    for (const font of uprightLatinFonts(new TextDecoder().decode(bytes))) {
      fonts.add(font);
    }
  }

  let font = 0;
  for (const name of fonts) {
    const info = yield* fs.stat(asset(`/app/assets/${name}`));
    font += Number(info.size);
  }

  return {
    sizes: { webJs, webCss, font },
    detail: `${files.length} JS files, ${stylesheets.length} stylesheet, fonts: ${[...fonts].join(", ") || "none"}`,
  };
});

const measureBackend = Effect.fn("sizeBudget.backend")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const outdir = yield* fs.makeTempDirectoryScoped({
    prefix: "teak-size-budget-",
  });
  // --containers-rollout=none: no Docker needed; the container images aren't
  // part of the Worker's size.
  const stdout = yield* exec(
    [
      "bun",
      "x",
      "wrangler",
      "deploy",
      "--dry-run",
      "--containers-rollout=none",
      "--outdir",
      outdir,
    ],
    {
      cwd: join(root, BACKEND_WORKER),
      env: { WRANGLER_SEND_METRICS: "false" },
    }
  );
  const backend = yield* Effect.fromResult(wranglerGzipBytes(stdout));
  return { sizes: { backend } };
}, Effect.scoped);

const measureStartup = Effect.fn("sizeBudget.startup")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const outdir = yield* fs.makeTempDirectoryScoped({
    prefix: "teak-startup-budget-",
  });
  const referenceConfig = join(outdir, "wrangler.json");
  yield* fs.writeFileString(join(outdir, "reference.js"), STARTUP_REFERENCE);
  yield* fs.writeFileString(
    referenceConfig,
    JSON.stringify({
      name: "startup-reference",
      main: "reference.js",
      compatibility_date: "2026-01-01",
    })
  );
  const load = Effect.fn("sizeBudget.load")(function* (deployArgs: string) {
    const stdout = yield* exec(
      [
        "bun",
        "x",
        "wrangler",
        "check",
        "startup",
        `--args=${deployArgs}`,
        "--outfile",
        join(outdir, "startup.cpuprofile"),
      ],
      {
        cwd: join(root, BACKEND_WORKER),
        env: { WRANGLER_SEND_METRICS: "false" },
      }
    );
    return yield* Effect.fromResult(wranglerStartupMs(stdout));
  });
  let backendMs = Number.POSITIVE_INFINITY;
  let referenceMs = Number.POSITIVE_INFINITY;
  // One at a time, in turns: side by side they would slow each other down, and
  // a machine that is busy for a while slows both.
  for (let run = 0; run < STARTUP_RUNS; run += 1) {
    referenceMs = Math.min(
      referenceMs,
      yield* load(`--config ${referenceConfig}`)
    );
    backendMs = Math.min(backendMs, yield* load("--containers-rollout=none"));
  }
  return { backendMs, referenceMs } satisfies Startup;
}, Effect.scoped);

export interface Row {
  readonly limit: number | undefined;
  readonly metric: Metric;
  readonly size: number;
}

export const rows = (sizes: Sizes, budget: Budget | undefined): Row[] =>
  METRICS.flatMap((metric) => {
    const size = sizes[metric];
    return size === undefined
      ? []
      : [{ metric, size, limit: budget?.[metric] }];
  });

export const overBudget = (all: readonly Row[]): Row[] =>
  all.filter((row) => row.limit !== undefined && row.size > row.limit);

export const lockable = (all: readonly Row[]): Row[] =>
  all.filter(
    (row) => row.limit !== undefined && row.size < row.limit * (1 - LOCK_IN_AT)
  );

/** A new limit: today's size plus the headroom, rounded up to a KB. */
export const limitFor = (size: number): number =>
  Math.ceil((size * (1 + HEADROOM)) / 1024) * 1024;

/**
 * The budget after `--update`: measured limits only ever go down, and
 * metrics this run didn't measure keep their limit.
 */
export const lowered = (budget: Budget | undefined, sizes: Sizes): Budget => {
  const next = { ...(budget ?? {}) } as Record<keyof Budget, number>;
  for (const metric of METRICS) {
    const size = sizes[metric];
    if (size === undefined) {
      continue;
    }
    const limit = limitFor(size);
    const current = budget?.[metric];
    next[metric] = current === undefined ? limit : Math.min(current, limit);
  }
  return next;
};

const status = (row: Row): string => {
  if (row.limit === undefined) {
    return "no limit";
  }
  if (row.size > row.limit) {
    return `over by ${kb(row.size - row.limit)}`;
  }
  return `${kb(row.limit - row.size)} under`;
};

export const table = (all: readonly Row[]): string =>
  all
    .map(
      (row) =>
        `${LABELS[row.metric].padEnd(30)} ${kb(row.size).padStart(10)}  limit ${row.limit === undefined ? "-" : kb(row.limit)}  (${status(row)})`
    )
    .join("\n");

export const markdown = (all: readonly Row[]): string =>
  [
    "### Size budget",
    "",
    "| What | Size | Limit | |",
    "| --- | ---: | ---: | --- |",
    ...all.map(
      (row) =>
        `| ${LABELS[row.metric]} | ${kb(row.size)} | ${row.limit === undefined ? "-" : kb(row.limit)} | ${row.limit !== undefined && row.size > row.limit ? "❌ " : ""}${status(row)} |`
    ),
    "",
  ].join("\n");

const readBudget = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(join(root, BUDGET_PATH));
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Budget))(text);
});

export const main = Effect.fn("sizeBudget")(function* (
  args: readonly string[],
  root = ROOT
) {
  const fs = yield* FileSystem.FileSystem;
  const only = args[args.indexOf("--only") + 1];
  const wantWeb = !args.includes("--only") || only === "web";
  const wantBackend = !args.includes("--only") || only === "backend";

  const sizes: Sizes = {};
  if (wantWeb) {
    const web = yield* measureWeb(root);
    Object.assign(sizes, web.sizes);
    yield* Console.log(`Web first load: ${web.detail}`);
  }
  if (wantBackend) {
    Object.assign(sizes, (yield* measureBackend(root)).sizes);
  }
  const startup = wantBackend ? yield* measureStartup(root) : undefined;

  const budget = yield* readBudget(root).pipe(
    Effect.catchTag("PlatformError", () => Effect.succeed(undefined))
  );
  const all = rows(sizes, budget);
  yield* Console.log(`\n${table(all)}`);
  yield* summary(markdown(all));
  if (startup) {
    const line = startupLine(startup, budget?.backendStartup);
    yield* Console.log(line);
    yield* summary(`${line}\n`);
  }

  if (args.includes("--update")) {
    const next = lowered(budget, sizes);
    yield* fs.writeFileString(
      join(root, BUDGET_PATH),
      `${JSON.stringify(next, null, 2)}\n`
    );
    yield* Console.log(`\nWrote ${BUDGET_PATH}.`);
    return;
  }

  const over = overBudget(all);
  if (over.length > 0) {
    return yield* new ScriptFailure({
      message: [
        "",
        "Over the size budget:",
        ...over.map(
          (row) =>
            `  ${LABELS[row.metric]}: ${kb(row.size)}, limit ${kb(row.limit ?? 0)}`
        ),
        "",
        "Make it smaller (lazy-load it, drop a dependency), or if the growth is worth it,",
        `raise that limit in ${BUDGET_PATH} and say why in the commit.`,
      ].join("\n"),
    });
  }
  const slow = startup && slowStart(startup, budget?.backendStartup);
  if (slow) {
    return yield* new ScriptFailure({ message: slow });
  }
  const wins = lockable(all);
  if (wins.length > 0) {
    const names = wins.map((row) => LABELS[row.metric]).join(", ");
    const hint = `Smaller than the budget: ${names}. Lock the win in with: bun run size-budget --update`;
    yield* Console.log(`\n${hint}`);
    if (process.env.GITHUB_ACTIONS) {
      yield* Console.log(`::notice title=Size budget::${hint}`);
    }
  }
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)).pipe(Effect.provide(Actions.layer)));
}

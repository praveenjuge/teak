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
 * - webJs: gzip bytes of the JS the library page preloads (the `__root__`,
 *   `/_app` and `/_app/` routes in TanStack Start's manifest), each file once.
 * - webCss: gzip bytes of the stylesheets that JS links.
 * - font: bytes of the upright Latin font files those stylesheets load (an
 *   `@font-face` with no `font-style: italic`, whose `unicode-range`, if any,
 *   covers "A"). Italic faces and other scripts load only when a page uses them.
 * - backend: the gzip upload size `wrangler deploy --dry-run` reports for
 *   apps/core-worker, the number Cloudflare's Worker size limit counts.
 */
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { Console, Effect, FileSystem, Schema } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Actions, exec, summary } from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
export const BUDGET_PATH = "scripts/ci/size-budget.json";
const WEB_OUTPUT = "apps/web/.cloudflare/output/v1/workers/default";
const CORE_WORKER = "apps/core-worker";

/** The routes a signed-in first visit to the library loads. */
export const FIRST_LOAD_ROUTES = ["__root__", "/_app", "/_app/"] as const;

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
});
export type Budget = typeof Budget.Type;

const gzipBytes = (bytes: Uint8Array): number => gzipSync(bytes).byteLength;

export const kb = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KB`;

/** What a built `_tanstack-start-manifest_v-*.js` module answers. */
export interface StartManifest {
  readonly routes: Readonly<
    Record<string, { readonly preloads?: readonly string[] } | undefined>
  >;
}

/**
 * The preloads of `routes` in TanStack Start's built manifest, each once,
 * in manifest order.
 */
export const manifestPreloads = (
  manifest: StartManifest,
  routes: readonly string[]
): string[] => {
  const files = new Set<string>();
  for (const route of routes) {
    const entry = manifest.routes[route];
    if (!entry) {
      throw new Error(`The manifest has no ${route} route.`);
    }
    for (const file of entry.preloads ?? []) {
      files.add(file);
    }
  }
  return [...files];
};

/**
 * Stylesheets a JS chunk links by absolute URL (`"/app/assets/<name>.css"`,
 * a `?url` import the root route puts in `<head>`). Vite's preload lists name
 * a lazy chunk's CSS without the leading slash; those load later, so they
 * don't count.
 */
export const linkedStylesheets = (source: string): string[] => [
  ...new Set(
    [...source.matchAll(/["'`](\/[\w./-]+\.css)["'`]/gu)].map(
      (match) => match[1] as string
    )
  ),
];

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
export const wranglerGzipBytes = (output: string): number => {
  const match = /Total Upload:.*gzip:\s*([\d.]+)\s*KiB/u.exec(output);
  if (!match) {
    throw new Error("wrangler printed no Total Upload line.");
  }
  return Math.round(Number(match[1]) * 1024);
};

const measureWeb = Effect.fn("sizeBudget.web")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const output = join(root, WEB_OUTPUT);
  const bundleAssets = join(output, "bundle/app/assets");
  const exists = yield* fs.exists(bundleAssets);
  if (!exists) {
    return yield* new ScriptFailure({
      message: `No web build at ${WEB_OUTPUT}. Build it first: cd apps/web && bun run build (or --only backend).`,
    });
  }
  const manifestName = (yield* fs.readDirectory(bundleAssets)).find((name) =>
    name.startsWith("_tanstack-start-manifest")
  );
  if (!manifestName) {
    return yield* new ScriptFailure({
      message: `No _tanstack-start-manifest in ${bundleAssets}.`,
    });
  }
  // The manifest is a module (minified with the Worker), so it is read by
  // importing it rather than by matching its text.
  const manifestModule = yield* Effect.tryPromise({
    try: () =>
      import(join(bundleAssets, manifestName)) as Promise<{
        tsrStartManifest: () => StartManifest;
      }>,
    catch: (error) =>
      new ScriptFailure({ message: `Can't load ${manifestName}: ${error}` }),
  });
  const preloads = yield* Effect.try({
    try: () =>
      manifestPreloads(manifestModule.tsrStartManifest(), FIRST_LOAD_ROUTES),
    catch: (error) => new ScriptFailure({ message: String(error) }),
  });
  const asset = (path: string) => join(output, "assets", path);

  let webJs = 0;
  const stylesheets = new Set<string>();
  for (const path of preloads) {
    const bytes = yield* fs.readFile(asset(path));
    webJs += gzipBytes(bytes);
    for (const sheet of linkedStylesheets(new TextDecoder().decode(bytes))) {
      if (yield* fs.exists(asset(sheet))) {
        stylesheets.add(sheet);
      }
    }
  }

  let webCss = 0;
  const fonts = new Set<string>();
  for (const sheet of stylesheets) {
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
    detail: `${preloads.length} JS files, ${stylesheets.size} stylesheets, fonts: ${[...fonts].join(", ") || "none"}`,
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
      cwd: join(root, CORE_WORKER),
      env: { WRANGLER_SEND_METRICS: "false" },
    }
  );
  const backend = yield* Effect.try({
    try: () => wranglerGzipBytes(stdout),
    catch: (error) => new ScriptFailure({ message: String(error) }),
  });
  return { sizes: { backend } };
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
  const next = { ...(budget ?? {}) } as Record<Metric, number>;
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

  const budget = yield* readBudget(root).pipe(
    Effect.catchTag("PlatformError", () => Effect.succeed(undefined))
  );
  const all = rows(sizes, budget);
  yield* Console.log(`\n${table(all)}`);
  yield* summary(markdown(all));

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

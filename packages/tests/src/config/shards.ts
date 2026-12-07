import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const TESTS_ROOT = join(import.meta.dirname, "../..");
const TIMINGS_PATH = join(import.meta.dirname, "shard-timings.json");

/** The Chromium suite's spec files, which `E2E_SHARD` splits. */
export const CHROMIUM_TESTS = [
  "src/journey/**/*.e2e.ts",
  "src/web/**/*.e2e.ts",
  "src/matrix/**/*.e2e.ts",
];

export type Timings = Record<string, number>;

export const readTimings = (): Timings =>
  JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as Timings;

export const specFiles = (patterns: readonly string[]): string[] =>
  [
    ...new Set(
      patterns.flatMap((pattern) => globSync(pattern, { cwd: TESTS_ROOT }))
    ),
  ].sort();

/**
 * Splits spec files into `total` shards by their measured seconds, longest
 * first onto the lightest shard. A file with no timing yet weighs the average,
 * so a new spec still runs in exactly one shard.
 */
export const shardFiles = (
  files: readonly string[],
  total: number,
  timings: Timings
): string[][] => {
  const known = files
    .map((file) => timings[file])
    .filter((s) => s !== undefined);
  const fallback =
    known.length > 0 ? known.reduce((sum, s) => sum + s, 0) / known.length : 1;
  const weighted = files
    .map((file) => ({ file, seconds: timings[file] ?? fallback }))
    .sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file));
  const shards = Array.from({ length: total }, () => ({
    files: [] as string[],
    seconds: 0,
  }));
  for (const { file, seconds } of weighted) {
    const lightest = shards.reduce((min, shard) =>
      shard.seconds < min.seconds ? shard : min
    );
    lightest.files.push(file);
    lightest.seconds += seconds;
  }
  return shards.map((shard) => shard.files.sort());
};

const SHARD = /^(\d+)\/(\d+)$/;

/**
 * The spec files of `E2E_SHARD=<index>/<total>`, or every pattern when it's
 * unset. CI sets it per matrix job instead of `--shard`, which cuts by test
 * count and leaves the slow editor and API files together.
 */
export const shardTests = (
  patterns: readonly string[],
  shard = process.env.E2E_SHARD
): string[] => {
  if (!shard) {
    return [...patterns];
  }
  const match = SHARD.exec(shard);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!(match && index >= 1 && index <= total)) {
    throw new Error(`E2E_SHARD must look like 2/4, not "${shard}"`);
  }
  const shards = shardFiles(specFiles(patterns), total, readTimings());
  return shards[index - 1] ?? [];
};

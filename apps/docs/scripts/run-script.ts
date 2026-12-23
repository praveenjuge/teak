import { readdir } from "node:fs/promises";

/** Every built page under `dist`, as sorted relative paths. */
export async function htmlFiles(dist: string): Promise<string[]> {
  const names = await readdir(dist, { recursive: true });
  return names.filter((name) => name.endsWith(".html")).sort();
}

/** Runs a build script; a failure prints its message and exits 1. */
export async function runScript(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

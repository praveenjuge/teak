import path from "node:path";

/**
 * One entry for both targets (README.md):
 *
 *   bun run screenshots seed [--apply | --refresh] [--docs]   (bun run seed showcase …)
 *   bun run screenshots store capture|render|publish …
 *   bun run screenshots docs capture|render …
 */
const STEPS: Record<string, Record<string, string[]>> = {
  seed: { "": ["bun", "../seed/seed.ts", "showcase"] },
  store: {
    capture: ["bun", "store/capture.ts"],
    render: ["bun", "store/render.ts"],
    publish: ["bash", "store/publish-apple.sh"],
  },
  docs: {
    capture: ["bun", "docs/capture.ts"],
    render: ["bun", "docs/render.ts"],
  },
};

const [target = "", ...rest] = process.argv.slice(2);
const steps = STEPS[target];
const step = target === "seed" ? "" : (rest.shift() ?? "");
const command = steps?.[step];
if (!command) {
  console.error(
    "Usage: bun run screenshots seed [--apply|--refresh] [--docs]\n" +
      "       bun run screenshots store capture|render|publish …\n" +
      "       bun run screenshots docs capture|render …"
  );
  process.exit(2);
}
const [tool, file, ...fixed] = command;
const proc = Bun.spawn(
  [tool, path.join(import.meta.dir, file), ...fixed, ...rest],
  {
    stdio: ["inherit", "inherit", "inherit"],
  }
);
process.exit(await proc.exited);

import { spawn } from "node:child_process";
import { Effect } from "effect";
import type { TeakClient } from "teak-sdk";
import { env } from "./env";

// `bun run seed <set>` from the repository root, as a person runs it.
export const runSeed = Effect.fnUntraced(function* (
  args: string[],
  apiKey: string
) {
  const proc = spawn("bun", ["run", "seed", ...args], {
    cwd: new URL("../../../", import.meta.url).pathname,
    env: { ...process.env, TEAK_API_KEY: apiKey, TEAK_API_URL: env.apiUrl },
  });
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  proc.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const code = yield* Effect.callback<number | null>((resume) => {
    proc.on("close", (status) => resume(Effect.succeed(status)));
    return Effect.sync(() => {
      proc.kill();
    });
  });
  if (code !== 0) {
    return yield* Effect.die(
      new Error(`bun run seed ${args.join(" ")} failed:\n${output}`)
    );
  }
  return output;
});

export const allCards = Effect.fnUntraced(function* (teak: TeakClient) {
  const items: Awaited<ReturnType<TeakClient["cards"]["list"]>>["items"] = [];
  let cursor: string | undefined;
  do {
    const page = yield* Effect.promise(() =>
      teak.cards.list({
        cursor,
        include: "content,metadata",
        limit: 100,
      })
    );
    items.push(...page.items);
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return items;
});

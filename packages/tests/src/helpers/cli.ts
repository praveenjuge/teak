import { spawn } from "node:child_process";
import { Data, Effect } from "effect";
import { env } from "./env";

class CliFailed extends Data.TaggedError("CliFailed")<{
  message: string;
  cause?: unknown;
}> {}
export const runCli = (args: string[], apiKey: string) =>
  Effect.callback<string, CliFailed>((resume) => {
    const proc = spawn("bun", ["apps/runCli/src/index.ts", ...args], {
      cwd: new URL("../../../../", import.meta.url).pathname,
      env: { ...process.env, TEAK_API_KEY: apiKey, TEAK_API_URL: env.apiUrl },
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    proc.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    proc.once("error", (error) =>
      resume(
        Effect.fail(new CliFailed({ cause: error, message: error.message }))
      )
    );
    proc.once("close", (code) =>
      resume(
        code === 0
          ? Effect.succeed(stdout.trim())
          : Effect.fail(
              new CliFailed({ message: `CLI failed: ${stderr || stdout}` })
            )
      )
    );
    return Effect.sync(() => {
      proc.kill();
    });
  });

/**
 * Unit Tests' renderer job: starts the renderer image at Cloudflare's basic
 * container size (a quarter CPU, 1 GB), once as is on :8080 and once with
 * every timeout scaled down on :8081, and waits for both to answer /health.
 */
import { Console, Effect, Schedule } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { exec } from "./actions.ts";

export const RENDERERS = [
  { name: "renderer", port: 8080, env: [] as string[] },
  {
    name: "renderer-timeout",
    port: 8081,
    env: ["-e", "RENDERER_TIMEOUT_SCALE=0.0001"],
  },
] as const;

export const waitForHealth = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
    Effect.mapError(
      (error) =>
        new ScriptFailure({ message: `${url} never came up: ${error.message}` })
    ),
    Effect.andThen(Console.log(`${url} is up.`))
  );

const start = Effect.fn("renderer.start")(function* (image: string) {
  for (const renderer of RENDERERS) {
    yield* exec([
      "docker",
      "run",
      "-d",
      "--name",
      renderer.name,
      "--cpus",
      "0.25",
      "--memory",
      "1g",
      "-p",
      `${renderer.port}:8080`,
      ...renderer.env,
      image,
    ]);
  }
  yield* Effect.forEach(
    RENDERERS,
    (renderer) => waitForHealth(`http://localhost:${renderer.port}/health`),
    { concurrency: "unbounded", discard: true }
  );
});

/**
 * What to show after a failed test. A test that timed out leaves its job
 * running, so the processes tell a stuck ffmpeg from a stuck server.
 */
const diagnostics = (name: string): string[][] => [
  ["docker", "top", name, "-eo", "pid,ppid,stat,wchan:24,etime,time,args"],
  ["docker", "stats", "--no-stream", name],
  ["docker", "logs", name],
];

const logs = Effect.forEach(
  RENDERERS.flatMap((renderer) => diagnostics(renderer.name)),
  (command) =>
    runCommand(command).pipe(
      Effect.flatMap(({ stderr, stdout }) =>
        Console.log(`--- ${command.join(" ")}\n${stdout}${stderr}`)
      ),
      Effect.ignore
    ),
  { discard: true }
);

if (import.meta.main) {
  const [command = "start", image = "teak-renderer"] = process.argv.slice(2);
  runScript(command === "logs" ? logs : start(image));
}

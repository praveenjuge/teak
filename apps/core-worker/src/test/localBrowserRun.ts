import { Effect } from "effect";
import type { QuickActions } from "../media/browserRender";

const READY = /Ready on (http:\/\/\S+)/u;
const WRANGLER = Bun.fileURLToPath(
  new URL("../bin/wrangler.js", import.meta.resolve("wrangler"))
);

const readyUrl = Effect.fnUntraced(function* (
  stream: ReadableStream<Uint8Array>
) {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let output = "";
  while (true) {
    const { done, value } = yield* Effect.promise(() => reader.read());
    if (done) {
      return yield* Effect.die(
        new Error(`wrangler dev stopped: ${output.slice(-1000)}`)
      );
    }
    output += decoder.decode(value, { stream: true });
    const url = READY.exec(output)?.[1];
    if (url) {
      reader.releaseLock();
      return url;
    }
  }
});

/**
 * Browser Run's Quick Actions as `wrangler dev` runs them: Cloudflare's own
 * simulation on a real local Chrome, which Wrangler downloads the first time.
 * With `remote`, Cloudflare's own browsers.
 */
export const localBrowserRun = Effect.fnUntraced(function* (remote: boolean) {
  const wrangler = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(
        [
          "node",
          WRANGLER,
          "dev",
          "--port",
          "0",
          ...(remote ? ["--env", "remote"] : []),
        ],
        {
          cwd: Bun.fileURLToPath(new URL("./browserRun", import.meta.url)),
          // `CI` has Wrangler start Chrome without its sandbox, which containers
          // and GitHub's runners don't allow.
          env: {
            ...process.env,
            ...(remote ? {} : { CI: "1" }),
            WRANGLER_SEND_METRICS: "false",
          },
          stderr: "ignore",
          stdout: "pipe",
        }
      )
    ),
    (child) =>
      Effect.promise(() => {
        child.kill();
        return child.exited;
      })
  );
  const url = yield* readyUrl(wrangler.stdout);
  const browser: QuickActions = {
    quickAction: (action: string, options: unknown) =>
      // eslint-disable-next-line teak/no-promise-code -- stands in for a binding, which answers with a Promise
      fetch(url, { body: JSON.stringify({ action, options }), method: "POST" }),
  };
  return browser;
});

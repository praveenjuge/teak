import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { makeLibraryLive } from "../../lib/libraryLive";
import type { LibraryLiveMessage } from "../../types/messages";

// A stand-in for the vault's live socket: it answers `WatchLibrary` the way
// apps/core-worker/src/backend/vault/live.ts does, with a resync chunk, then
// sends one change.
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop(true);
  }
});

const vault = () => {
  const seen = { closed: 0, protocols: [] as string[] };
  const server = Bun.serve({
    fetch(request, bun) {
      seen.protocols.push(request.headers.get("sec-websocket-protocol") ?? "");
      return bun.upgrade(request, {
        headers: { "Sec-WebSocket-Protocol": "teak-live" },
      })
        ? undefined
        : new Response("upgrade", { status: 426 });
    },
    port: 0,
    websocket: {
      close() {
        seen.closed += 1;
      },
      message(ws, raw) {
        const frame = JSON.parse(String(raw)) as {
          _tag: string;
          id?: string;
        };
        if (frame._tag !== "Request") {
          return;
        }
        const chunk = (cardIds: string[], resync: boolean) =>
          ws.send(
            JSON.stringify({
              _tag: "Chunk",
              requestId: frame.id,
              values: [{ cardIds, resync, tables: [] }],
            })
          );
        chunk([], true);
        setTimeout(() => chunk(["card_1"], false), 20);
      },
    },
  });
  servers.push(server);
  return { seen, server };
};

const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i += 1) {
    await Bun.sleep(10);
  }
};

test("listeners get the vault's changes, and the last one leaving closes the socket", async () => {
  const { seen, server } = vault();
  const handled: LibraryLiveMessage[] = [];
  const posted: LibraryLiveMessage[] = [];
  const live = makeLibraryLive({
    apiBase: () => `http://localhost:${server.port}/api`,
    onChange: (change) =>
      Effect.sync(() => {
        handled.push({ cardIds: [...change.cardIds], resync: change.resync });
      }),
    runFork: (effect) => Effect.runFork(effect),
    token: Effect.succeed("token-1"),
  });

  const leave = live.add({ post: (change) => posted.push(change) });
  await waitFor(() => posted.length === 2);

  expect(seen.protocols[0]).toContain("teak-auth.token-1");
  expect(posted).toEqual([
    { cardIds: [], resync: true },
    { cardIds: ["card_1"], resync: false },
  ]);
  expect(handled).toEqual(posted);

  leave();
  await waitFor(() => seen.closed === 1);
  expect(seen.closed).toBe(1);
  expect(live.isWatching()).toBe(false);
});

test("no sign-in, no socket", async () => {
  const { seen, server } = vault();
  const live = makeLibraryLive({
    apiBase: () => `http://localhost:${server.port}/api`,
    onChange: () => Effect.void,
    runFork: (effect) => Effect.runFork(effect),
    token: Effect.succeed(null),
  });
  const leave = live.add({ post: () => undefined });
  await Bun.sleep(50);
  leave();
  expect(seen.protocols).toEqual([]);
});

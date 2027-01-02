import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { testSession } from "../test/writeCalls";
import type { WriteCall } from "../writes/serve";
import {
  closeLiveSockets,
  type LiveReads,
  liveFeed,
  liveMessage,
} from "./live";
import { socketsEndedBy } from "./liveSessions";

class FakeSocket {
  sent: unknown[] = [];
  closed: [number, string] | null = null;
  private attachment: unknown;

  constructor(attachment: unknown) {
    this.attachment = attachment;
  }

  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code: number, reason: string) {
    this.closed = [code, reason];
  }
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return this.attachment;
  }
}

const socket = (openedAt = Date.now()) =>
  new FakeSocket({ openedAt, watches: [] });

const URL_OPENED = "https://teak.test/api/app/live";

/** A signed-in app's socket, as the vault accepts it. */
const appSocket = (session = "session_1") =>
  new FakeSocket({
    openedAt: Date.now(),
    session,
    url: URL_OPENED,
    watches: [],
  });

const nothing = () => Effect.die(new Error("nobody asked for cards"));
const noCards: LiveReads = { cards: nothing, counts: nothing };
const noCounts = () => Effect.succeed({});

const stateWith = (sockets: FakeSocket[]) =>
  ({ getWebSockets: () => sockets }) as unknown as DurableObjectState;

const message = (ws: FakeSocket, frame: unknown) =>
  Effect.runSync(
    liveMessage(ws as unknown as WebSocket, JSON.stringify(frame))
  );

const watch = (ws: FakeSocket, id: number) =>
  message(ws, { _tag: "Request", id, tag: "WatchLibrary", headers: [] });

const watchCards = (ws: FakeSocket, id: number) =>
  message(ws, {
    _tag: "Request",
    id,
    tag: "WatchLibrary",
    payload: { cards: true },
    headers: [],
  });

const settle = () =>
  Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 80)));

describe("live library socket", () => {
  it("a subscription starts with a resync change", () => {
    const ws = socket();
    watch(ws, 1);
    expect(ws.sent).toEqual([
      {
        _tag: "Chunk",
        requestId: 1,
        values: [{ cardIds: [], tables: [], resync: true }],
      },
    ]);
  });

  it.live("writes in one burst reach every subscription as one change", () =>
    Effect.gen(function* () {
      const a = socket();
      const b = socket();
      watch(a, 1);
      watch(b, 7);
      a.sent = [];
      b.sent = [];
      const feed = liveFeed(stateWith([a, b]), noCards);
      feed.note("cards", "card1");
      feed.note("cards", "card2");
      feed.note("cards", "card1");
      feed.note("folders", "folder1");
      // Internal tables change behind every request and are never pushed.
      feed.note("rate_limits", "x");
      feed.note("card_search_documents", "y");
      yield* settle();
      const change = {
        cardIds: ["card1", "card2"],
        tables: ["folders"],
        resync: false,
      };
      expect(a.sent).toEqual([
        { _tag: "Chunk", requestId: 1, values: [change] },
      ]);
      expect(b.sent).toEqual([
        { _tag: "Chunk", requestId: 7, values: [change] },
      ]);
    })
  );

  it.live("only an app that asked gets the changed cards themselves", () =>
    Effect.gen(function* () {
      const asked = appSocket();
      const older = appSocket();
      // A key's or connected app's socket, which has no session.
      const key = socket();
      watchCards(asked, 1);
      watch(older, 1);
      watchCards(key, 1);
      const all = [asked, older, key];
      for (const ws of all) {
        ws.sent = [];
      }
      const reads: unknown[] = [];
      const feed = liveFeed(stateWith(all), {
        cards: (cardIds, url) => {
          reads.push([cardIds, url]);
          return Effect.succeed({ cards: [{ id: "a" }], deletedIds: ["b"] });
        },
        counts: (changed) => {
          reads.push(changed);
          return Effect.succeed({ cardCount: 1 });
        },
      });
      feed.note("cards", "a");
      feed.note("cards", "b");
      yield* settle();
      expect(reads).toEqual([
        [["a", "b"], URL_OPENED],
        { cards: true, folders: false },
      ]);
      // Exactly the message apps got before cards came along.
      const ids = { cardIds: ["a", "b"], tables: [], resync: false };
      const said = (change: unknown) => [
        { _tag: "Chunk", requestId: 1, values: [change] },
      ];
      expect(older.sent).toEqual(said(ids));
      expect(key.sent).toEqual(said(ids));
      expect(asked.sent).toEqual(
        said({
          ...ids,
          cards: [{ id: "a" }],
          cardCount: 1,
          deletedIds: ["b"],
        })
      );
    })
  );

  it.live("a change to many cards, or to none, brings its counts alone", () =>
    Effect.gen(function* () {
      const ws = appSocket();
      watchCards(ws, 1);
      ws.sent = [];
      const asked: unknown[] = [];
      const feed = liveFeed(stateWith([ws]), {
        cards: nothing,
        counts: (changed) => {
          asked.push(changed);
          return Effect.succeed({});
        },
      });
      feed.note("folders", "f");
      yield* settle();
      for (let card = 0; card < 26; card++) {
        feed.note("cards", `card${card}`);
      }
      yield* settle();
      expect(ws.sent).toHaveLength(2);
      expect(asked).toEqual([
        { cards: false, folders: true },
        { cards: true, folders: false },
      ]);
      expect(JSON.stringify(ws.sent)).not.toContain("deletedIds");
    })
  );

  it.live("a slow read of cards never lets a later change overtake it", () =>
    Effect.gen(function* () {
      const ws = appSocket();
      watchCards(ws, 1);
      ws.sent = [];
      let reads = 0;
      const feed = liveFeed(stateWith([ws]), {
        cards: () => {
          reads += 1;
          const cards = [{ version: reads }];
          return Effect.succeed({ cards }).pipe(
            Effect.delay(reads === 1 ? 150 : 0)
          );
        },
        counts: noCounts,
      });
      feed.note("cards", "a");
      yield* settle();
      feed.note("cards", "a");
      yield* Effect.sleep(250);
      expect(
        ws.sent.map(
          (sent) =>
            (sent as { values: { cards: { version: number }[] }[] }).values[0]
              .cards[0].version
        )
      ).toEqual([1, 2]);
    })
  );

  it("signing out a session closes its sockets alone", () => {
    const [out, kept, key] = [appSocket("out"), appSocket("kept"), socket()];
    Effect.runSync(
      closeLiveSockets(stateWith([out, kept, key]), (id) => id === "out")
    );
    expect(out.closed?.[0]).toBe(4003);
    expect(kept.closed).toBeNull();
    expect(key.closed).toBeNull();
  });

  it("revoking a key or app makes those sockets reconnect, not devices", () => {
    const ended = (call: Partial<WriteCall>) => {
      const ends = socketsEndedBy({
        input: { body: undefined, params: {}, query: {} },
        kind: "v1",
        session: testSession("owner"),
        ...call,
      } as WriteCall);
      const [device, key] = [appSocket("other_device"), socket()];
      if (ends) {
        Effect.runSync(closeLiveSockets(stateWith([device, key]), ends));
      }
      return [device.closed?.[0], key.closed?.[0]];
    };
    for (const operationId of [
      "revokeApiKey",
      "revokeAllApiKeys",
      "rotateApiKey",
      "disconnectConnection",
    ] as const) {
      expect(ended({ operationId })).toEqual([undefined, 4001]);
    }
    expect(ended({ kind: "oauthDisconnect" })).toEqual([undefined, 4001]);
    expect(ended({ operationId: "revokeOtherSessions" })).toEqual([
      4003,
      undefined,
    ]);
    expect(ended({ operationId: "createApiKey" })).toEqual([
      undefined,
      undefined,
    ]);
  });

  it.live("writes only to internal tables push nothing", () =>
    Effect.gen(function* () {
      const ws = socket();
      watch(ws, 1);
      ws.sent = [];
      const feed = liveFeed(stateWith([ws]), noCards);
      feed.note("rate_limits", "x");
      feed.note("workflow_dispatches", "y");
      yield* settle();
      expect(ws.sent).toEqual([]);
    })
  );

  it.live("an interrupted subscription gets no more changes", () =>
    Effect.gen(function* () {
      const ws = socket();
      watch(ws, 1);
      message(ws, { _tag: "Interrupt", requestId: 1, interruptors: [] });
      ws.sent = [];
      const feed = liveFeed(stateWith([ws]), noCards);
      feed.note("cards", "card1");
      yield* settle();
      expect(ws.sent).toEqual([]);
    })
  );

  it.live("a socket past its age closes instead of getting a change", () =>
    Effect.gen(function* () {
      const ws = socket(Date.now() - 2 * 60 * 60 * 1000);
      watch(ws, 1);
      ws.sent = [];
      const feed = liveFeed(stateWith([ws]), noCards);
      feed.note("cards", "card1");
      yield* settle();
      expect(ws.sent).toEqual([]);
      expect(ws.closed?.[0]).toBe(4001);
    })
  );

  it.live(
    "pings get pongs; unknown procedures fail; bad frames are skipped",
    () =>
      Effect.gen(function* () {
        const ws = socket();
        message(ws, { _tag: "Ping" });
        message(ws, { _tag: "Request", id: 3, tag: "DropTables", headers: [] });
        message(ws, { _tag: "Ack", requestId: 3 });
        message(ws, { nonsense: true });
        expect(ws.sent).toEqual([
          { _tag: "Pong" },
          {
            _tag: "Exit",
            requestId: 3,
            exit: {
              _tag: "Failure",
              cause: [{ _tag: "Die", defect: "Unknown procedure DropTables" }],
            },
          },
        ]);
        yield* liveMessage(ws as unknown as WebSocket, "not json");
        expect(ws.closed?.[0]).toBe(1003);
      })
  );
});

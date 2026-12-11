import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { liveFeed, liveMessage } from "./live";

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

const stateWith = (sockets: FakeSocket[]) =>
  ({ getWebSockets: () => sockets }) as unknown as DurableObjectState;

const message = (ws: FakeSocket, frame: unknown) =>
  Effect.runSync(
    liveMessage(ws as unknown as WebSocket, JSON.stringify(frame))
  );

const watch = (ws: FakeSocket, id: number) =>
  message(ws, { _tag: "Request", id, tag: "WatchLibrary", headers: [] });

const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

describe("live library socket", () => {
  test("a subscription starts with a resync change", () => {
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

  test("writes in one burst reach every subscription as one change", async () => {
    const a = socket();
    const b = socket();
    watch(a, 1);
    watch(b, 7);
    a.sent = [];
    b.sent = [];
    const feed = liveFeed(stateWith([a, b]));
    feed.note("cards", "card1");
    feed.note("cards", "card2");
    feed.note("cards", "card1");
    feed.note("folders", "folder1");
    // Internal tables change behind every request and are never pushed.
    feed.note("rate_limits", "x");
    feed.note("card_search_documents", "y");
    await settle();
    const change = {
      cardIds: ["card1", "card2"],
      tables: ["folders"],
      resync: false,
    };
    expect(a.sent).toEqual([{ _tag: "Chunk", requestId: 1, values: [change] }]);
    expect(b.sent).toEqual([{ _tag: "Chunk", requestId: 7, values: [change] }]);
  });

  test("writes only to internal tables push nothing", async () => {
    const ws = socket();
    watch(ws, 1);
    ws.sent = [];
    const feed = liveFeed(stateWith([ws]));
    feed.note("rate_limits", "x");
    feed.note("workflow_dispatches", "y");
    await settle();
    expect(ws.sent).toEqual([]);
  });

  test("an interrupted subscription gets no more changes", async () => {
    const ws = socket();
    watch(ws, 1);
    message(ws, { _tag: "Interrupt", requestId: 1, interruptors: [] });
    ws.sent = [];
    const feed = liveFeed(stateWith([ws]));
    feed.note("cards", "card1");
    await settle();
    expect(ws.sent).toEqual([]);
  });

  test("a socket past its age closes instead of getting a change", async () => {
    const ws = socket(Date.now() - 2 * 60 * 60 * 1000);
    watch(ws, 1);
    ws.sent = [];
    const feed = liveFeed(stateWith([ws]));
    feed.note("cards", "card1");
    await settle();
    expect(ws.sent).toEqual([]);
    expect(ws.closed?.[0]).toBe(4001);
  });

  test("pings get pongs; unknown procedures fail; bad frames are skipped", () => {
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
    Effect.runSync(liveMessage(ws as unknown as WebSocket, "not json"));
    expect(ws.closed?.[0]).toBe(1003);
  });
});

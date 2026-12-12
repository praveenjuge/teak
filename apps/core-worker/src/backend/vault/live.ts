import {
  LIVE_PING_FRAME,
  LIVE_PONG_FRAME,
  LIVE_PROTOCOL,
  LibraryChange,
  WatchLibrary,
} from "@teak/api/live";
import { Effect, Option, Result, Schema } from "effect";

// Live library updates from the vault (`@teak/api/live`): open apps hold a
// hibernatable WebSocket to their account's vault, which pushes a
// `LibraryChange` to every subscriber shortly after writes commit. The socket
// speaks effect/rpc's JSON wire format, answered here frame by frame, not by
// RpcServer, whose fibers would keep the object awake: between changes the
// object hibernates, and the keep-alive pings are answered by the runtime
// itself (`setWebSocketAutoResponse`) without waking it.

/** What a live socket remembers across hibernation. */
interface LiveAttachment {
  /** When the socket opened, ms: sockets older than `LIVE_MAX_AGE_MS` close. */
  readonly openedAt: number;
  /** The open `WatchLibrary` requests' ids. */
  readonly watches: ReadonlyArray<string | number>;
}

/** The tag every live socket is accepted with. */
const LIVE_TAG = "live";

/**
 * How long one socket may stay open. Its credential was checked when it
 * opened; closing it makes the app reconnect with a fresh one.
 */
export const LIVE_MAX_AGE_MS = 60 * 60 * 1000;

/** At most this many live sockets per account (open tabs, extension). */
export const LIVE_MAX_SOCKETS = 32;

/** How long writes are gathered into one change. */
const FLUSH_DELAY_MS = 50;

/** The most card ids one change names; past it, a change asks for a resync. */
const MAX_CARD_IDS = 200;

/**
 * The tables whose writes apps show. The rest (search rows, embeddings,
 * rate limits, outbox) change behind every request, and pushing them would
 * make each read set off another.
 */
const SHOWN_TABLES: ReadonlySet<string> = new Set([
  "card_links",
  "card_opens",
  "export_jobs",
  "folder_cards",
  "folder_rule_runs",
  "folders",
  "highlights",
  "import_jobs",
  "link_paste_jobs",
  "tag_operations",
]);

const encodeChange = Schema.encodeSync(LibraryChange);

const RequestId = Schema.Union([Schema.String, Schema.Number]);

/** The client frames the vault acts on; others (`Ack`, `Eof`) are ignored. */
const ClientFrame = Schema.Union([
  Schema.Struct({
    _tag: Schema.tag("Request"),
    id: RequestId,
    tag: Schema.String,
  }),
  Schema.Struct({ _tag: Schema.tag("Interrupt"), requestId: RequestId }),
  Schema.Struct({ _tag: Schema.tag("Ping") }),
]);

const decodeFrame = Schema.decodeUnknownOption(ClientFrame);

const attachmentOf = (ws: WebSocket): LiveAttachment =>
  (ws.deserializeAttachment() as LiveAttachment | null) ?? {
    openedAt: 0,
    watches: [],
  };

const send = (ws: WebSocket, message: unknown) =>
  Effect.sync(() => {
    // A socket closing as we send: its close handler cleans up.

    Result.try(() => ws.send(JSON.stringify(message)));
  });

const chunk = (requestId: string | number, change: LibraryChange) => ({
  _tag: "Chunk",
  requestId,
  values: [encodeChange(change)],
});

/** Makes the runtime answer keep-alive pings itself, without waking the object. */
export const answerLivePings = (state: DurableObjectState) => {
  state.setWebSocketAutoResponse(
    new WebSocketRequestResponsePair(LIVE_PING_FRAME, LIVE_PONG_FRAME)
  );
};

/**
 * Accepts a live socket for an upgrade the Worker already authorized, or
 * refuses past `LIVE_MAX_SOCKETS`.
 */
export const acceptLive = (state: DurableObjectState): Response => {
  const open = state.getWebSockets(LIVE_TAG);
  if (open.length >= LIVE_MAX_SOCKETS) {
    // The oldest goes; its app reconnects only if it is still open.
    open[0]?.close(4008, "Too many live connections");
  }
  const { 0: client, 1: server } = new WebSocketPair();
  state.acceptWebSocket(server, [LIVE_TAG]);
  server.serializeAttachment({
    openedAt: Date.now(),
    watches: [],
  } satisfies LiveAttachment);
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "Sec-WebSocket-Protocol": LIVE_PROTOCOL },
  });
};

/** A frame from a live socket: subscribe, unsubscribe or ping. */
export const liveMessage = (ws: WebSocket, data: string | ArrayBuffer) =>
  Effect.gen(function* () {
    const text =
      typeof data === "string" ? data : new TextDecoder().decode(data);
    const decoded = Result.try(() => JSON.parse(text) as unknown);
    if (Result.isFailure(decoded)) {
      return yield* Effect.sync(() => ws.close(1003, "Not JSON"));
    }
    const parsed = decoded.success;
    for (const raw of Array.isArray(parsed) ? parsed : [parsed]) {
      const frame = decodeFrame(raw);
      if (Option.isNone(frame)) {
        continue;
      }
      yield* onFrame(ws, frame.value);
    }
  });

const onFrame = (
  ws: WebSocket,
  frame: typeof ClientFrame.Type
): Effect.Effect<void> => {
  switch (frame._tag) {
    case "Ping":
      return send(ws, { _tag: "Pong" });
    case "Interrupt":
      return Effect.sync(() => {
        const attachment = attachmentOf(ws);
        ws.serializeAttachment({
          ...attachment,
          watches: attachment.watches.filter((id) => id !== frame.requestId),
        } satisfies LiveAttachment);
      });
    case "Request": {
      if (frame.tag !== WatchLibrary._tag) {
        return send(ws, {
          _tag: "Exit",
          requestId: frame.id,
          exit: {
            _tag: "Failure",
            cause: [{ _tag: "Die", defect: `Unknown procedure ${frame.tag}` }],
          },
        });
      }
      return Effect.andThen(
        Effect.sync(() => {
          const attachment = attachmentOf(ws);
          ws.serializeAttachment({
            ...attachment,
            watches: [...attachment.watches, frame.id],
          } satisfies LiveAttachment);
        }),
        // Anything may have changed while the app wasn't listening.
        send(
          ws,
          chunk(
            frame.id,
            new LibraryChange({ cardIds: [], tables: [], resync: true })
          )
        )
      );
    }
    default:
      return Effect.void;
  }
};

/** What the vault gathers between flushes. */
export interface LiveFeed {
  /** A document of `table` was written; flushed to subscribers shortly. */
  readonly note: (table: string, id: string) => void;
}

/**
 * The vault's live feed: writes are noted as they happen (rolled-back ones
 * too, which only costs a needless read) and sent as one change per burst.
 */
export const liveFeed = (state: DurableObjectState): LiveFeed => {
  const cardIds = new Set<string>();
  const tables = new Set<string>();
  let scheduled = false;

  const flush = () => {
    scheduled = false;
    const sockets = state.getWebSockets(LIVE_TAG);
    const overflow = cardIds.size > MAX_CARD_IDS;
    const change = new LibraryChange({
      cardIds: overflow ? [] : [...cardIds],
      tables: [...tables],
      resync: overflow,
    });
    cardIds.clear();
    tables.clear();
    const now = Date.now();
    for (const ws of sockets) {
      const attachment = attachmentOf(ws);
      if (now - attachment.openedAt > LIVE_MAX_AGE_MS) {
        ws.close(4001, "Reconnect with a fresh credential");
        continue;
      }
      for (const requestId of attachment.watches) {
        Effect.runSync(send(ws, chunk(requestId, change)));
      }
    }
  };

  return {
    note: (table, id) => {
      if (table === "cards") {
        cardIds.add(id);
      } else if (SHOWN_TABLES.has(table)) {
        tables.add(table);
      } else {
        return;
      }
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, FLUSH_DELAY_MS);
      }
    },
  };
};

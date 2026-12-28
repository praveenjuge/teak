import {
  LIVE_PING_FRAME,
  LIVE_PONG_FRAME,
  LIVE_PROTOCOL,
  LibraryChange,
  WatchLibrary,
} from "@teak/api/live";
import {
  Clock,
  Duration,
  Effect,
  MutableRef,
  Option,
  Result,
  Schema,
  Semaphore,
} from "effect";

// Live library updates from the vault (`@teak/api/live`): open apps hold a
// hibernatable WebSocket to their account's vault, which pushes a
// `LibraryChange` to every subscriber shortly after writes commit. The socket
// speaks effect/rpc's JSON wire format, answered here frame by frame, not by
// RpcServer, whose fibers would keep the object awake: between changes the
// object hibernates, and the keep-alive pings are answered by the runtime
// itself (`setWebSocketAutoResponse`) without waking it.

interface LiveAttachment {
  /** Whether it asked for the changed cards themselves. */
  readonly cards?: boolean;
  /** When the socket opened, ms: sockets older than `LIVE_MAX_AGE_MS` close. */
  readonly openedAt: number;
  /** The Teak app session it opened with; none for a key or connected app. */
  readonly session?: string;
  /** The address it opened with, which cards' `appUrl` follows. */
  readonly url?: string;
  readonly watches: readonly (string | number)[];
}

const LIVE_TAG = "live";

/**
 * How long one socket may stay open. Its credential was checked when it
 * opened; closing it makes the app reconnect with a fresh one.
 */
export const LIVE_MAX_AGE_MS = 60 * 60 * 1000;

export const LIVE_MAX_SOCKETS = 32;

const FLUSH_DELAY = Duration.millis(50);

const MAX_CARD_IDS = 200;

/** Changes to more cards than this bring only their ids. */
const MAX_LIVE_CARDS = 25;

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

/** The tables the folder list is built from. */
const FOLDER_TABLES = ["folder_cards", "folders"];

const encodeChange = Schema.encodeSync(LibraryChange);

const RequestId = Schema.Union([Schema.String, Schema.Number]);

const ClientFrame = Schema.Union([
  Schema.Struct({
    _tag: Schema.tag("Request"),
    id: RequestId,
    tag: Schema.String,
    payload: Schema.optionalKey(Schema.Unknown),
  }),
  Schema.Struct({ _tag: Schema.tag("Interrupt"), requestId: RequestId }),
  Schema.Struct({ _tag: Schema.tag("Ping") }),
]);

const wantsCards = Schema.is(Schema.Struct({ cards: Schema.Literal(true) }));

const decodeFrame = Schema.decodeUnknownOption(ClientFrame);

const attachmentOf = (ws: WebSocket): LiveAttachment =>
  (ws.deserializeAttachment() as LiveAttachment | null) ?? {
    openedAt: 0,
    watches: [],
  };

// A socket that is already gone refuses both; there is nothing left to tell.
const send = (ws: WebSocket, message: unknown) =>
  Effect.ignore(Effect.try(() => ws.send(JSON.stringify(message))));

const close = (ws: WebSocket, code: number, reason: string) =>
  Effect.ignore(Effect.try(() => ws.close(code, reason)));

const chunk = (requestId: string | number, change: LibraryChange) => ({
  _tag: "Chunk",
  requestId,
  values: [encodeChange(change)],
});

export const answerLivePings = (state: DurableObjectState) => {
  state.setWebSocketAutoResponse(
    new WebSocketRequestResponsePair(LIVE_PING_FRAME, LIVE_PONG_FRAME)
  );
};

/**
 * Accepts a live socket for an upgrade the Worker already authorized, or
 * refuses past `LIVE_MAX_SOCKETS`.
 */
export const acceptLive = Effect.fnUntraced(function* (
  state: DurableObjectState,
  opening: { readonly session: string | null; readonly url: string }
) {
  const open = state.getWebSockets(LIVE_TAG);
  if (open.length >= LIVE_MAX_SOCKETS) {
    open[0]?.close(4008, "Too many live connections");
  }
  const { 0: client, 1: server } = new WebSocketPair();
  state.acceptWebSocket(server, [LIVE_TAG]);
  server.serializeAttachment({
    openedAt: yield* Clock.currentTimeMillis,
    ...(opening.session === null ? {} : { session: opening.session }),
    url: opening.url,
    watches: [],
  } satisfies LiveAttachment);
  return new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "Sec-WebSocket-Protocol": LIVE_PROTOCOL },
  });
});

export const liveMessage = (ws: WebSocket, data: string | ArrayBuffer) =>
  Effect.gen(function* () {
    const text =
      typeof data === "string" ? data : new TextDecoder().decode(data);
    const decoded = Result.try(() => JSON.parse(text) as unknown);
    if (Result.isFailure(decoded)) {
      return yield* close(ws, 1003, "Not JSON");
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
            // A key or connected app hears which cards changed, no more.
            cards:
              attachment.session !== undefined && wantsCards(frame.payload),
            watches: [...attachment.watches, frame.id],
          } satisfies LiveAttachment);
        }),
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

export interface LiveFeed {
  readonly note: (table: string, id: string) => void;
}

interface PendingChange {
  readonly cardIds: Set<string>;
  readonly tables: Set<string>;
}

/** The changed cards as they are now, those that fit, and those deleted. */
export type ReadLiveCards = (
  cardIds: readonly string[],
  url: string
) => Effect.Effect<Pick<LibraryChange, "cards" | "deletedIds">>;

/** The card count and folders a change brings, for the parts it touched. */
export type ReadLiveCounts = (changed: {
  readonly cards: boolean;
  readonly folders: boolean;
}) => Effect.Effect<Pick<LibraryChange, "cardCount" | "folders">>;

export interface LiveReads {
  readonly cards: ReadLiveCards;
  readonly counts: ReadLiveCounts;
}

/** Closes the sockets of signed-out sessions: `signedOut` picks them. */
export const closeLiveSessions = (
  state: DurableObjectState,
  signedOut: (session: string) => boolean
) =>
  Effect.forEach(
    state.getWebSockets(LIVE_TAG),
    (ws) => {
      const { session } = attachmentOf(ws);
      return session !== undefined && signedOut(session)
        ? close(ws, 4003, "Signed out")
        : Effect.void;
    },
    { discard: true }
  );

const pushChange = (
  state: DurableObjectState,
  reads: LiveReads,
  { cardIds, tables }: PendingChange
) =>
  Effect.gen(function* () {
    const overflow = cardIds.size > MAX_CARD_IDS;
    const change = new LibraryChange({
      cardIds: overflow ? [] : [...cardIds],
      tables: [...tables],
      resync: overflow,
    });
    const now = yield* Clock.currentTimeMillis;
    const sockets = state
      .getWebSockets(LIVE_TAG)
      .map((ws) => ({ attachment: attachmentOf(ws), ws }));
    const asking = sockets.find(
      ({ attachment }) =>
        attachment.cards &&
        attachment.watches.length > 0 &&
        now - attachment.openedAt <= LIVE_MAX_AGE_MS
    )?.attachment.url;
    const fits =
      change.cardIds.length > 0 && change.cardIds.length <= MAX_LIVE_CARDS;
    const withCards =
      asking === undefined
        ? change
        : new LibraryChange({
            ...change,
            ...(fits ? yield* reads.cards(change.cardIds, asking) : {}),
            ...(yield* reads.counts({
              cards: cardIds.size > 0,
              folders: FOLDER_TABLES.some((table) => tables.has(table)),
            })),
          });
    for (const { attachment, ws } of sockets) {
      if (now - attachment.openedAt > LIVE_MAX_AGE_MS) {
        yield* close(ws, 4001, "Reconnect with a fresh credential");
        continue;
      }
      yield* Effect.forEach(
        attachment.watches,
        (requestId) =>
          send(ws, chunk(requestId, attachment.cards ? withCards : change)),
        { discard: true }
      );
    }
  });

/**
 * Collects the writes of a burst and pushes them as one change. A write
 * notes itself synchronously, inside its transaction; the first of a burst
 * starts a fiber that ends with the push, so nothing keeps the object awake
 * between changes.
 */
export const liveFeed = (
  state: DurableObjectState,
  reads: LiveReads
): LiveFeed => {
  const pending = MutableRef.make(Option.none<PendingChange>());

  // Reading cards signs their file links, which waits: one push at a time
  // keeps a card's older state from arriving last.
  const oneAtATime = Semaphore.makeUnsafe(1);

  const push = Effect.suspend(() => {
    const change = MutableRef.get(pending);
    MutableRef.set(pending, Option.none());
    return Option.match(change, {
      onNone: () => Effect.void,
      onSome: (noted) => pushChange(state, reads, noted),
    });
  }).pipe(oneAtATime.withPermits(1), Effect.delay(FLUSH_DELAY));

  const noted = (): PendingChange => {
    const open = MutableRef.get(pending);
    if (Option.isSome(open)) {
      return open.value;
    }
    const change: PendingChange = { cardIds: new Set(), tables: new Set() };
    MutableRef.set(pending, Option.some(change));
    Effect.runFork(push);
    return change;
  };

  return {
    note: (table, id) => {
      if (table === "cards") {
        noted().cardIds.add(id);
      } else if (SHOWN_TABLES.has(table)) {
        noted().tables.add(table);
      }
    },
  };
};

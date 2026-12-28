import { Effect, Layer, Schedule, Schema, Stream } from "effect";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

// Live library updates: the account's vault tells every open app, over one
// WebSocket, which cards changed the moment a write commits, so a screen
// reads again at once instead of polling while cards process. The socket
// speaks effect/rpc's JSON wire format; the vault answers it without
// RpcServer so its sockets can hibernate between changes.

/** What the vault says after writes commit: what to read again. */
export class LibraryChange extends Schema.Class<LibraryChange>("LibraryChange")(
  {
    /** Cards written (created, edited, processed, trashed) since the last change. */
    cardIds: Schema.Array(Schema.String),
    /**
     * Those cards as they are now, each as `getCard` answers it with
     * `includeTrashed`. Only a signed-in app that asked for them
     * (`WatchLibrary`'s `cards`) gets them, and only what fits: a card in
     * neither this nor `deletedIds` is to be read.
     */
    cards: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    /**
     * How many cards are outside Trash now, as `getMe` counts them: sent
     * where `cards` can be, whenever a card changed. A server that sends it
     * also names `folder_cards` whenever a folder's count changed.
     */
    cardCount: Schema.optionalKey(Schema.Number),
    /** Those of them deleted for good, sent with `cards`. */
    deletedIds: Schema.optionalKey(Schema.Array(Schema.String)),
    /**
     * Every folder now, as `listFolders` answers them: sent where `cards`
     * can be, when a folder or the cards in one changed. Read the folders
     * when it's missing.
     */
    folders: Schema.optionalKey(Schema.Array(Schema.Unknown)),
    /** Other tables written, by name (`folders`, `jobs`, `card_tags`, …). */
    tables: Schema.Array(Schema.String),
    /**
     * True on the first change of a subscription: anything may have changed
     * while the app wasn't listening, so it reads everything on screen again.
     */
    resync: Schema.Boolean,
  }
) {}

/** Streams the account's library changes until the socket closes. */
export class WatchLibrary extends Rpc.make("WatchLibrary", {
  payload: {
    /** Whether changes should bring small sets of changed cards along. */
    cards: Schema.optionalKey(Schema.Boolean),
  },
  success: LibraryChange,
  stream: true,
}) {}

export class TeakLive extends RpcGroup.make(WatchLibrary) {}

/** The subprotocol the vault answers with. */
export const LIVE_PROTOCOL = "teak-live";

/** The subprotocol prefix that carries the caller's credential. */
export const LIVE_AUTH_PROTOCOL_PREFIX = "teak-auth.";

/** The path of the socket, under the API base (`…/api`). */
export const LIVE_PATH = "/app/live";

/** The header the Worker hands a signed-in app's session to the vault in. */
export const LIVE_SESSION_HEADER = "x-teak-live-session";

/** The exact frames the socket's keep-alive uses (`RpcClient`'s pings). */
export const LIVE_PING_FRAME = JSON.stringify({ _tag: "Ping" });
export const LIVE_PONG_FRAME = JSON.stringify({ _tag: "Pong" });

/** The socket's URL for an API base such as `https://api.teakvault.com/api`. */
export const liveUrl = (apiBase: string): string => {
  const url = new URL(`${apiBase.replace(/\/+$/u, "")}${LIVE_PATH}`);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.toString();
};

/** The subprotocols a client offers: the live protocol and its credential. */
export const liveProtocols = (token: string): string[] => [
  LIVE_PROTOCOL,
  `${LIVE_AUTH_PROTOCOL_PREFIX}${token}`,
];

/** The credential a client offered, from `Sec-WebSocket-Protocol`. */
export const liveTokenOf = (header: string | null): string | null => {
  for (const offered of (header ?? "").split(",")) {
    const protocol = offered.trim();
    if (protocol.startsWith(LIVE_AUTH_PROTOCOL_PREFIX)) {
      return protocol.slice(LIVE_AUTH_PROTOCOL_PREFIX.length) || null;
    }
  }
  return null;
};

export interface LiveOptions {
  /** The API base, such as `https://api.teakvault.com/api`. */
  readonly apiBase: string;
  /** Asks for changed cards inside the changes; off unless set. */
  readonly cards?: boolean;
  /** How long to wait between reconnects; a backoff capped at 30 s by default. */
  readonly retry?: Schedule.Schedule<unknown, unknown>;
  /**
   * The caller's credential (an AuthKit session token or an API key), read
   * again for every connection so a reconnect uses a fresh one. `null` ends
   * the stream: there is no one signed in to listen for.
   */
  readonly token: Effect.Effect<string | null>;
}

const defaultRetry = Schedule.min([
  Schedule.exponential("1 second", 2),
  Schedule.spaced("30 seconds"),
]);

/** One connection's changes: the socket and its RPC client live as long as the stream. */
const connection = (url: string, token: string, cards: boolean) =>
  Stream.unwrap(
    Effect.map(RpcClient.make(TeakLive), (client) =>
      client.WatchLibrary(cards ? { cards } : {})
    )
  ).pipe(
    Stream.provide(
      RpcClient.layerProtocolSocket().pipe(
        Layer.provide(
          Socket.layerWebSocket(url, { protocols: liveProtocols(token) })
        ),
        Layer.provide(RpcSerialization.layerJson)
      )
    )
  );

/**
 * The account's library changes, reconnecting with a fresh credential after
 * the socket drops. Each connection starts with a `resync` change.
 * Needs a `WebSocketConstructor` (`Socket.layerWebSocketConstructorGlobal`
 * in browsers, extension service workers and Bun).
 */
export const libraryChanges = (
  options: LiveOptions
): Stream.Stream<LibraryChange, never, Socket.WebSocketConstructor> => {
  const url = liveUrl(options.apiBase);
  return Stream.unwrap(
    Effect.map(options.token, (token) =>
      token === null
        ? Stream.empty
        : connection(url, token, options.cards ?? false)
    )
  ).pipe(
    // A closed or refused socket ends this connection; the next one reads
    // the credential again.
    Stream.catchCause(() => Stream.fail("disconnected" as const)),
    Stream.retry(options.retry ?? defaultRetry),
    Stream.catchCause(() => Stream.empty)
  );
};

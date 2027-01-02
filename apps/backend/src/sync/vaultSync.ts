import { decodeV1Request } from "@teak/api/requestCheck";
import {
  CardWrites,
  SYNC_PROTOCOL,
  SYNC_STORE_ID,
  type SyncEvent,
  syncWriteOf,
  TeakSync,
} from "@teak/api/sync";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
} from "effect";
import {
  EventLog,
  EventLogServerUnencrypted,
  SqlEventLogServerUnencrypted,
} from "effect/eventlog";
import type { StoreId } from "effect/eventlog/EventLogMessage";
import { NetAddress } from "effect/net";
import { RpcSerialization, RpcServer } from "effect/rpc";
import { Socket, SocketServer } from "effect/socket";
import { SqlClient } from "effect/sql";
import type { ApiCardSource } from "../backend/auth/v1Caller";
import type { ReadResponse } from "../backend/reads/appApi";
import { LiveSession } from "../backend/vault/liveSessions";
import {
  type VaultSqlClient,
  VaultStorage,
} from "../backend/vault/vaultStorage";
import type { WriteCall } from "../backend/writes/serve";

// The vault's end of offline sync. It keeps the account's journal in its own
// SQLite (`sync_journal_*`) and applies a new entry as the `/v1` write it
// stands for before the entry joins the journal, so each one runs once.
//
// Sync sockets are accepted, not hibernated: an app opens one only while it has
// entries to send.

export interface SyncCaller {
  readonly cardSource: ApiCardSource;
  /** The Teak app session it opened with; none for a key or connected app. */
  readonly session?: LiveSession;
  readonly teakUserId: string;
}

/** An accepted socket, served until it closes or `ended` finishes. */
export interface SyncSocket {
  readonly ended: Effect.Effect<void>;
  readonly socket: Socket.Socket;
}

export type ApplyWrite<R> = (
  call: Extract<WriteCall, { kind: "v1" }>
) => Effect.Effect<ReadResponse, never, R>;

const MAX_SOCKET_MS = 10 * 60 * 1000;

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
);

/**
 * Whether a write's answer isn't its outcome yet: it failed, was rate
 * limited, or an earlier attempt still holds its idempotency key.
 */
export const retriesLater = ({
  body,
  status,
}: Pick<ReadResponse, "body" | "status">): boolean =>
  status >= 500 ||
  status === 429 ||
  (status === 409 &&
    Option.exists(decodeRefusal(body), ({ code }) => code === "IN_PROGRESS"));

const socketServer = (sockets: Queue.Dequeue<SyncSocket>) =>
  SocketServer.SocketServer.of({
    address: NetAddress.unixPathAddress("teak-sync"),
    run: (handler) =>
      Effect.forever(
        Effect.flatMap(Queue.take(sockets), ({ ended, socket }) =>
          Effect.forkChild(
            handler(socket).pipe(
              Effect.raceFirst(ended),
              Effect.timeout(MAX_SOCKET_MS),
              Effect.ignore({ log: "Debug" })
            )
          )
        )
      ),
  });

/**
 * `server`, accepted only as its reader starts to listen. Messages wait until
 * then. Accepted before, while the vault's first sync sets itself up, it would
 * lose the app's opening message, and the app would wait for an answer.
 * Closed once its reader is done, which Effect leaves to us: an app cut off
 * from this side hears of it at once.
 */
export const acceptedOnceRead = (
  server: Socket.WebSocketLike & { accept: () => void }
) =>
  Socket.fromWebSocket(
    Effect.acquireRelease(
      Effect.sync(() => {
        server.accept();
        return server;
      }),
      // One the app closed may refuse to close again.
      () => Effect.ignore(Effect.try(() => server.close(1000, "Closed")))
    ),
    { disableReconnects: true }
  );

const ownerOnly = Layer.succeed(
  EventLogServerUnencrypted.EventLogServerAuthorization,
  EventLogServerUnencrypted.EventLogServerAuthorization.of({
    authorizeIdentity: () => Effect.void,
    authorizeRead: () => Effect.void,
    authorizeWrite: () => Effect.void,
  })
);

/**
 * The journal on the vault's SQLite. Its writes run as their own SQL
 * transactions; a whole batch is serialized by a semaphore instead, so the
 * writes applied for its entries run outside a storage transaction, as
 * every other vault write does.
 */
const journalStorage = Layer.effect(EventLogServerUnencrypted.Storage)(
  Effect.gen(function* () {
    const storage = yield* SqlEventLogServerUnencrypted.makeStorage({
      entryTablePrefix: "sync_journal",
      remoteIdTable: "sync_journal_remote_id",
    });
    const batches = yield* Semaphore.make(1);
    return EventLogServerUnencrypted.Storage.of({
      ...storage,
      withTransaction: (effect) => batches.withPermits(1)(effect),
    });
  })
);

const handlersFor = <R>(
  caller: Effect.Effect<SyncCaller>,
  apply: ApplyWrite<R>
) => {
  const run = (event: SyncEvent, entryId: string) =>
    Effect.gen(function* () {
      const { cardSource, teakUserId } = yield* caller;
      const write = syncWriteOf(event);
      const url = `https://sync.invalid${write.path}`;
      const refused = (status: number) =>
        Effect.logInfo("Sync entry refused", {
          operationId: write.operationId,
          status,
        });
      const decoded = decodeV1Request(write.operationId, {
        body: write.body,
        params: write.params,
        query: new URL(url).searchParams,
      });
      if ("refusal" in decoded) {
        return yield* refused(400);
      }
      // A dropped socket interrupts the batch between writes, not inside one.
      const answer = yield* Effect.uninterruptible(
        apply({
          kind: "v1",
          cardSource,
          // A save may have landed before, without its answer reaching the app.
          idempotencyKey:
            event.event === "CardSaved"
              ? event.payload.saveId
              : `sync:${entryId}`,
          input: decoded.input,
          operationId: write.operationId,
          session: null,
          teakUserId,
          url,
        })
      );
      if (retriesLater(answer)) {
        return yield* Effect.die(
          new Error(`Sync write ${write.operationId} answered ${answer.status}`)
        );
      }
      if (answer.status >= 400) {
        yield* refused(answer.status);
      }
    }).pipe(
      Effect.withSpan("sync.apply", {
        attributes: { "teak.event": event.event },
      })
    );
  return EventLog.group(CardWrites, (handlers) =>
    handlers
      .handle("CardSaved", ({ entry, payload }) =>
        run({ event: "CardSaved", payload }, entry.idString)
      )
      .handle("CardEdited", ({ entry, payload }) =>
        run({ event: "CardEdited", payload }, entry.idString)
      )
      .handle("CardFavoriteSet", ({ entry, payload }) =>
        run({ event: "CardFavoriteSet", payload }, entry.idString)
      )
      .handle("CardPinSet", ({ entry, payload }) =>
        run({ event: "CardPinSet", payload }, entry.idString)
      )
      .handle("CardTrashed", ({ entry, payload }) =>
        run({ event: "CardTrashed", payload }, entry.idString)
      )
      .handle("CardRestored", ({ entry, payload }) =>
        run({ event: "CardRestored", payload }, entry.idString)
      )
  );
};

export const syncServerLayer = <R>(options: {
  readonly apply: ApplyWrite<R>;
  readonly caller: Effect.Effect<SyncCaller>;
  readonly sockets: Queue.Dequeue<SyncSocket>;
}) =>
  EventLogServerUnencrypted.layer(
    TeakSync,
    handlersFor(options.caller, options.apply)
  ).pipe(
    Layer.provide(RpcServer.layerProtocolSocketServer),
    Layer.provide(RpcSerialization.layerSchemaBinary()),
    Layer.provide(
      Layer.succeed(SocketServer.SocketServer, socketServer(options.sockets))
    ),
    Layer.provide([
      ownerOnly,
      EventLogServerUnencrypted.layerStoreMappingStatic({
        storeId: SYNC_STORE_ID as StoreId,
      }),
    ]),
    Layer.provide(journalStorage),
    Layer.provide(
      Layer.effect(SqlClient.SqlClient)(
        Effect.map(
          VaultStorage,
          (storage) => storage.stores().vault.sql as VaultSqlClient
        )
      )
    )
  );

export interface VaultSyncOptions<R> {
  readonly apply: ApplyWrite<R>;
  readonly fork: (
    effect: Effect.Effect<never, unknown, R | VaultStorage>
  ) => Fiber.Fiber<never, unknown>;
}

export class VaultSync<R> {
  private caller: SyncCaller | null = null;
  /** The open sockets' sessions, if they have one, by what ends each. */
  private readonly open = new Map<
    Deferred.Deferred<void>,
    string | undefined
  >();
  private readonly sockets = Effect.runSync(Queue.unbounded<SyncSocket>());
  private server: Fiber.Fiber<never, unknown> | null = null;

  private readonly options: VaultSyncOptions<R>;

  constructor(options: VaultSyncOptions<R>) {
    this.options = options;
  }

  accept(caller: SyncCaller): Response {
    this.caller = caller;
    this.start();
    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    const end = Deferred.makeUnsafe<void>();
    this.open.set(end, caller.session?.id);
    Queue.offerUnsafe(this.sockets, {
      ended: Deferred.await(end).pipe(
        Effect.ensuring(Effect.sync(() => this.open.delete(end)))
      ),
      socket: Effect.runSync(acceptedOnceRead(server)),
    });
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": SYNC_PROTOCOL },
    });
  }

  /** Ends the sockets `ends` picks by their session, as `closeLiveSockets`. */
  endSockets(
    ends: (session: string | undefined) => boolean
  ): Effect.Effect<void> {
    return Effect.forEach(
      [...this.open].filter(([, session]) => ends(session)),
      ([end]) => Deferred.succeed(end, undefined),
      { discard: true }
    );
  }

  private start(): void {
    if (this.server !== null) {
      return;
    }
    const layer = syncServerLayer({
      apply: this.options.apply,
      caller: Effect.suspend(() =>
        this.caller === null
          ? Effect.die(new Error("Sync entry before any sync socket"))
          : Effect.succeed(this.caller)
      ),
      sockets: this.sockets,
    });
    const fiber = this.options.fork(
      Layer.launch(layer).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            this.server = null;
          }).pipe(
            Effect.andThen(
              Exit.isFailure(exit)
                ? Effect.logError("Sync server stopped", exit.cause)
                : Effect.void
            )
          )
        )
      )
    );
    this.server = fiber;
  }

  close(): Effect.Effect<void> {
    const server = this.server;
    this.server = null;
    return server ? Fiber.interrupt(server).pipe(Effect.asVoid) : Effect.void;
  }
}

const decodeSyncCaller = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      cardSource: Schema.String,
      session: Schema.optionalKey(LiveSession),
      teakUserId: Schema.String,
    })
  )
);

export const syncCallerOf = (header: string | null): SyncCaller | null =>
  header
    ? Option.match(decodeSyncCaller(header), {
        onNone: () => null,
        onSome: ({ cardSource, ...caller }) => ({
          ...caller,
          cardSource: cardSource as ApiCardSource,
        }),
      })
    : null;

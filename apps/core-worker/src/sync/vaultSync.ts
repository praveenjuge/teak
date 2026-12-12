import {
  CardWrites,
  SYNC_PROTOCOL,
  SYNC_STORE_ID,
  type SyncEvent,
  syncWriteOf,
  TeakSync,
} from "@teak/api/sync";
import {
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
import {
  type VaultSqlClient,
  VaultStorage,
} from "../backend/vault/vaultStorage";
import type { WriteCall } from "../backend/writes/serve";

// The vault's end of offline sync (`@teak/api/sync`). The vault keeps the
// account's journal in its own SQLite (effect/eventlog's SQL storage, in
// `sync_journal_*` tables) and serves it over effect/rpc to every sync socket
// the Worker hands it (`./route.ts`). A new entry is applied as the `/v1`
// write it stands for before it joins the journal, so each one runs once.
//
// Sync sockets are accepted, not hibernated: an app opens one only while it
// has entries to send, and closes it once they're acknowledged.

/** Who the Worker checked: the account and the app behind the socket. */
export interface SyncCaller {
  readonly cardSource: ApiCardSource;
  readonly teakUserId: string;
}

/** How the vault applies one write: `UserVault.serveWrite`'s own path. */
export type ApplyWrite<R> = (
  call: Extract<WriteCall, { kind: "v1" }>
) => Effect.Effect<ReadResponse, never, R>;

/** How long one sync socket may stay open. */
const MAX_SOCKET_MS = 10 * 60 * 1000;

/**
 * Whether a write's answer means "try again later": the vault or a store
 * failed, or the account is rate limited. Anything else, a refusal included
 * (the card was deleted meanwhile, say), is the entry's outcome.
 */
export const retriesLater = (status: number): boolean =>
  status >= 500 || status === 429;

/** The sockets the Worker hands over, served by RpcServer as they arrive. */
const socketServer = (sockets: Queue.Dequeue<Socket.Socket>) =>
  SocketServer.SocketServer.of({
    address: NetAddress.unixPathAddress("teak-sync"),
    run: (handler) =>
      Effect.forever(
        Effect.flatMap(Queue.take(sockets), (socket) =>
          Effect.forkChild(
            handler(socket).pipe(
              Effect.timeout(MAX_SOCKET_MS),
              Effect.ignore({ log: "Debug" })
            )
          )
        )
      ),
  });

/** Every client is the vault's owner: the Worker checked it at the upgrade. */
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

const handlersFor = <R>(caller: () => SyncCaller, apply: ApplyWrite<R>) => {
  const run = (event: SyncEvent, entryId: string) =>
    Effect.gen(function* () {
      const { cardSource, teakUserId } = caller();
      const write = syncWriteOf(event);
      const answer = yield* apply({
        kind: "v1",
        body: write.body,
        cardSource,
        idempotencyKey: `sync:${entryId}`,
        operationId: write.operationId,
        params: write.params,
        session: null,
        teakUserId,
        url: `https://sync.invalid${write.path}`,
      });
      if (retriesLater(answer.status)) {
        // The batch fails and the app sends it again later.
        return yield* Effect.die(
          new Error(`Sync write ${write.operationId} answered ${answer.status}`)
        );
      }
      if (answer.status >= 400) {
        yield* Effect.logInfo("Sync entry refused", {
          operationId: write.operationId,
          status: answer.status,
        });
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

/** The sync server's layer: RpcServer over the handed-over sockets. */
export const syncServerLayer = <R>(options: {
  readonly apply: ApplyWrite<R>;
  readonly caller: () => SyncCaller;
  readonly sockets: Queue.Dequeue<Socket.Socket>;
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
          // `vaultSqlClient` builds it as a `SqlClient` too.
          (storage) => storage.stores().vault.sql as VaultSqlClient
        )
      )
    )
  );

export interface VaultSyncOptions<R> {
  readonly apply: ApplyWrite<R>;
  /** Runs the server for as long as the object lives. */
  readonly fork: (
    effect: Effect.Effect<never, unknown, R | VaultStorage>
  ) => Fiber.Fiber<never, unknown>;
}

/**
 * One vault's sync server, started with the first socket and kept while the
 * object is awake.
 */
export class VaultSync<R> {
  private caller: SyncCaller | null = null;
  private readonly sockets = Effect.runSync(Queue.unbounded<Socket.Socket>());
  private server: Fiber.Fiber<never, unknown> | null = null;

  private readonly options: VaultSyncOptions<R>;

  constructor(options: VaultSyncOptions<R>) {
    this.options = options;
  }

  /** Accepts a sync upgrade the Worker checked for `caller`. */
  accept(caller: SyncCaller): Response {
    this.caller = caller;
    this.start();
    const [client, server] = Object.values(new WebSocketPair()) as [
      WebSocket,
      WebSocket,
    ];
    server.accept();
    const socket = Effect.runSync(
      Socket.fromWebSocket(Effect.succeed(server), {
        disableReconnects: true,
      })
    );
    Queue.offerUnsafe(this.sockets, socket);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": SYNC_PROTOCOL },
    });
  }

  private start(): void {
    if (this.server !== null) {
      return;
    }
    const layer = syncServerLayer({
      apply: this.options.apply,
      caller: () => {
        if (this.caller === null) {
          throw new Error("Sync entry before any sync socket");
        }
        return this.caller;
      },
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

  /** Stops the server; sockets it held close with it. */
  close(): Effect.Effect<void> {
    const server = this.server;
    this.server = null;
    return server ? Fiber.interrupt(server).pipe(Effect.asVoid) : Effect.void;
  }
}

const decodeSyncCaller = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ cardSource: Schema.String, teakUserId: Schema.String })
  )
);

/** The caller the Worker handed over, or null when the header is missing. */
export const syncCallerOf = (header: string | null): SyncCaller | null =>
  header
    ? Option.match(decodeSyncCaller(header), {
        onNone: () => null,
        onSome: ({ cardSource, teakUserId }) => ({
          cardSource: cardSource as ApiCardSource,
          teakUserId,
        }),
      })
    : null;

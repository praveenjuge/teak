import { Context, type Duration, Effect, Layer, Schedule } from "effect";
import {
  EventJournal,
  EventLog,
  EventLogEncryption,
  EventLogRemote,
} from "effect/eventlog";
import type { StoreId } from "effect/eventlog/EventLogMessage";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import { LIVE_AUTH_PROTOCOL_PREFIX } from "./live";
import {
  CardWrites,
  SYNC_PROTOCOL,
  SYNC_STORE_ID,
  type SyncEvent,
  syncUrl,
  TeakSync,
} from "./sync";

/**
 * The device's own handlers do nothing: the vault applies each entry, and
 * the live socket (`./live.ts`) tells every app what changed.
 */
export const deviceHandlers = EventLog.group(CardWrites, (handlers) =>
  handlers
    .handle("CardSaved", () => Effect.void)
    .handle("CardEdited", () => Effect.void)
    .handle("CardFavoriteSet", () => Effect.void)
    .handle("CardPinSet", () => Effect.void)
    .handle("CardTrashed", () => Effect.void)
    .handle("CardRestored", () => Effect.void)
);

/** A new device identity, as text to keep (`EventLog.encodeIdentityString`). */
export const newSyncIdentity: Effect.Effect<string> =
  EventLog.makeIdentity.pipe(
    Effect.map(EventLog.encodeIdentityString),
    Effect.provide(EventLogEncryption.layerSubtle)
  );

/**
 * The device's journal: `EventLog` over `journal`, as the identity
 * `identity` (from {@link newSyncIdentity}) names it.
 */
export const deviceJournal = <E, R>(options: {
  readonly identity: string;
  readonly journal: Layer.Layer<EventJournal.EventJournal, E, R>;
}) =>
  EventLog.layer(TeakSync, deviceHandlers).pipe(
    Layer.provideMerge(options.journal),
    Layer.provide(
      Layer.succeed(
        EventLog.Identity,
        EventLog.decodeIdentityString(options.identity)
      )
    ),
    Layer.provide(
      Layer.succeed(EventLog.CurrentStoreId, SYNC_STORE_ID as StoreId)
    )
  );

/** Writes one event to the device's journal. */
export const journalWrite = (event: SyncEvent) =>
  Effect.flatMap(EventLog.makeClient(TeakSync), (write) =>
    write(event as Parameters<typeof write>[0])
  ).pipe(
    Effect.provideService(EventLog.CurrentStoreId, SYNC_STORE_ID as StoreId)
  );

/** The sync socket as an `EventLogRemote`, for `token`'s account. */
const remoteLayer = (apiBase: string, token: string) =>
  EventLogRemote.layerUnencrypted.pipe(
    Layer.provide(RpcClient.layerProtocolSocket()),
    Layer.provide(
      Socket.layerWebSocket(syncUrl(apiBase), {
        protocols: [SYNC_PROTOCOL, `${LIVE_AUTH_PROTOCOL_PREFIX}${token}`],
      })
    ),
    Layer.provide(RpcSerialization.layerSchemaBinary())
  );

export interface SyncOptions {
  /** The API base, such as `https://api.teakvault.com/api`. */
  readonly apiBase: string;
  /** How long to connect and have the vault acknowledge everything. */
  readonly timeout?: Duration.Input;
  /** The caller's credential; `null` when no one is signed in. */
  readonly token: Effect.Effect<string | null>;
}

/**
 * Whether the journal holds entries the vault `remote` hasn't acknowledged.
 * `withRemoteUncommited` marks the entries sent when its callback succeeds,
 * so this one fails: it only looks.
 */
const hasUnsent = (remote: EventLogRemote.EventLogRemote["Service"]) =>
  Effect.flatMap(EventJournal.EventJournal, (journal) =>
    journal.withRemoteUncommited(remote.id, () =>
      Effect.fail("unsent" as const)
    )
  ).pipe(
    Effect.as(false),
    Effect.catchIf(
      (error) => error === "unsent",
      () => Effect.succeed(true)
    )
  );

/**
 * Opens one sync connection, sends every entry the vault hasn't
 * acknowledged (and takes the other devices' entries), then closes it.
 * Answers whether the journal is fully sent; a refusal or a dropped
 * connection answers `false`, to try again later.
 */
export const syncOnce = (options: SyncOptions) =>
  Effect.gen(function* () {
    const token = yield* options.token;
    if (token === null) {
      return false;
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const services = yield* Layer.build(
          remoteLayer(options.apiBase, token)
        );
        const remote = Context.get(services, EventLogRemote.EventLogRemote);
        yield* hasUnsent(remote).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("250 millis"),
            until: (unsent) => !unsent,
          })
        );
        return true;
      })
    ).pipe(Effect.timeout(options.timeout ?? "30 seconds"));
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.as(Effect.logDebug("Sync didn't finish", cause), false)
    )
  );

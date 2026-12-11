import { Schema } from "effect";
import { EventGroup, EventLog } from "effect/eventlog";
import type { PublicApiOperationId } from "./contract";

// Offline saves and edits: an app that can't reach Teak writes the change to
// an effect/eventlog journal on the device (IndexedDB) instead of failing.
// When it's back online the journal syncs over one WebSocket to the
// account's vault, which keeps its own copy of the journal and applies each
// new entry once, as the `/v1` write it stands for. An entry's id is that
// write's idempotency key, so a retried sync never writes twice.

/** A `/v1` request body, as the API reads it; the vault checks it. */
const Body = Schema.Record(Schema.String, Schema.Unknown);

const CardId = Schema.String;

/** The events the journal carries, one per offline-capable `/v1` write. */
export const CardWrites = EventGroup.empty
  .add({
    tag: "CardSaved",
    // A new card has no id yet: the device names the save.
    primaryKey: (payload) => payload.saveId,
    payload: Schema.Struct({ saveId: Schema.String, card: Body }),
  })
  .add({
    tag: "CardEdited",
    primaryKey: (payload) => payload.cardId,
    payload: Schema.Struct({ cardId: CardId, changes: Body }),
  })
  .add({
    tag: "CardFavoriteSet",
    primaryKey: (payload) => payload.cardId,
    payload: Schema.Struct({ cardId: CardId, isFavorited: Schema.Boolean }),
  })
  .add({
    tag: "CardPinSet",
    primaryKey: (payload) => payload.cardId,
    payload: Schema.Struct({ cardId: CardId, isPinned: Schema.Boolean }),
  })
  .add({
    tag: "CardTrashed",
    primaryKey: (payload) => payload.cardId,
    payload: Schema.Struct({ cardId: CardId }),
  })
  .add({
    tag: "CardRestored",
    primaryKey: (payload) => payload.cardId,
    payload: Schema.Struct({ cardId: CardId }),
  });

/** The journal's schema, shared by the apps and the vault. */
export const TeakSync = EventLog.schema(CardWrites);

/** An event the journal carries, by tag, with its payload. */
export type SyncEvent = {
  [Tag in keyof SyncPayloads]: { event: Tag; payload: SyncPayloads[Tag] };
}[keyof SyncPayloads];

interface SyncPayloads {
  CardEdited: { cardId: string; changes: Record<string, unknown> };
  CardFavoriteSet: { cardId: string; isFavorited: boolean };
  CardPinSet: { cardId: string; isPinned: boolean };
  CardRestored: { cardId: string };
  CardSaved: { card: Record<string, unknown>; saveId: string };
  CardTrashed: { cardId: string };
}

/** The `/v1` write an event stands for. */
export interface SyncWrite {
  /** The JSON body, or `""` for an operation that reads none. */
  readonly body: string;
  readonly method: "DELETE" | "PATCH" | "POST";
  readonly operationId: PublicApiOperationId;
  readonly params: Record<string, string>;
  /** The path under `/v1`, for the write's request URL. */
  readonly path: string;
}

const cardPath = (cardId: string, rest = "") =>
  `/v1/cards/${encodeURIComponent(cardId)}${rest}`;

const writes: {
  [Tag in keyof SyncPayloads]: (payload: SyncPayloads[Tag]) => SyncWrite;
} = {
  CardSaved: (payload) => ({
    body: JSON.stringify(payload.card),
    method: "POST",
    operationId: "createCard",
    params: {},
    path: "/v1/cards",
  }),
  CardEdited: (payload) => ({
    body: JSON.stringify(payload.changes),
    method: "PATCH",
    operationId: "updateCard",
    params: { cardId: payload.cardId },
    path: cardPath(payload.cardId),
  }),
  CardFavoriteSet: (payload) => ({
    body: JSON.stringify({ isFavorited: payload.isFavorited }),
    method: "PATCH",
    operationId: "setCardFavorite",
    params: { cardId: payload.cardId },
    path: cardPath(payload.cardId, "/favorite"),
  }),
  CardPinSet: (payload) => ({
    body: JSON.stringify({ isPinned: payload.isPinned }),
    method: "PATCH",
    operationId: "setCardPinned",
    params: { cardId: payload.cardId },
    path: cardPath(payload.cardId, "/pin"),
  }),
  CardTrashed: (payload) => ({
    body: "",
    method: "DELETE",
    operationId: "deleteCard",
    params: { cardId: payload.cardId },
    path: cardPath(payload.cardId),
  }),
  CardRestored: (payload) => ({
    body: "",
    method: "POST",
    operationId: "restoreCard",
    params: { cardId: payload.cardId },
    path: cardPath(payload.cardId, "/restore"),
  }),
};

/** The `/v1` write an event stands for. */
export const syncWriteOf = (event: SyncEvent): SyncWrite =>
  (writes[event.event] as (payload: SyncEvent["payload"]) => SyncWrite)(
    event.payload
  );

/** The one journal store each account has. */
export const SYNC_STORE_ID = "library";

/** The app API path of the sync socket, under the API base (`…/api`). */
export const SYNC_PATH = "/app/sync";

/** The subprotocol the vault answers sync sockets with. */
export const SYNC_PROTOCOL = "teak-sync";

/** The header the Worker hands the checked caller to the vault in. */
export const SYNC_CALLER_HEADER = "x-teak-sync-caller";

/** The sync socket's URL for an API base such as `https://api.teakvault.com/api`. */
export const syncUrl = (apiBase: string): string => {
  const url = new URL(`${apiBase.replace(/\/+$/u, "")}${SYNC_PATH}`);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  return url.toString();
};

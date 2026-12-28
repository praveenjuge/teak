import { shuffleRank } from "@teak/shared/search/shuffle";
import { Effect, Option, Result, Schema } from "effect";
import type { VaultDb } from "../reads/context";
import { deleteMeta, readMeta, writeMeta } from "../vault/meta";
import type { CardDoc } from "./finish";

// Today's Revisit decks: which cards each view dealt, so every device shows
// the same ones. They live in `vault_meta` as one row, replaced each day.

const DECKS_KEY = "revisit_decks";

/** Views remembered in a day; the oldest is dropped, and dealt afresh. */
const MAX_VIEWS = 20;

/** A card nobody saved, opened or kept for this long is due a visit. */
const REVISIT_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const DayDeck = Schema.Struct({
  hasMore: Schema.Boolean,
  ids: Schema.Array(Schema.String),
  /** A card kept since then is done for today. */
  since: Schema.Finite,
  view: Schema.String,
});
export type DayDeck = typeof DayDeck.Type;

const DayDecks = Schema.Struct({
  day: Schema.String,
  decks: Schema.Array(DayDeck),
});

const StoredDecks = Schema.fromJsonString(DayDecks);
const decodeDecks = Schema.decodeUnknownOption(StoredDecks);
const encodeDecks = Schema.encodeSync(StoredDecks);

/** The row as stored, to tell whether another device changed it since. */
export const readRevisitDecks = (vault: VaultDb) => readMeta(vault, DECKS_KEY);

export const clearRevisitDecks = (vault: VaultDb) =>
  Effect.asVoid(deleteMeta(vault, DECKS_KEY));

export const deckOfDay = (
  stored: string | undefined,
  day: string,
  view: string
): { day: string; deck: DayDeck | undefined; others: readonly DayDeck[] } => {
  const decks = Option.getOrUndefined(decodeDecks(stored));
  // A device a time zone behind stays on the day the others have started.
  if (!decks || decks.day < day) {
    return { day, deck: undefined, others: [] };
  }
  return {
    day: decks.day,
    deck: decks.decks.find((deck) => deck.view === view),
    others: decks.decks.filter((deck) => deck.view !== view),
  };
};

export const writeRevisitDeck = (
  vault: VaultDb,
  day: string,
  others: readonly DayDeck[],
  deck: DayDeck
) =>
  writeMeta(
    vault,
    DECKS_KEY,
    encodeDecks({ day, decks: [...others, deck].slice(-MAX_VIEWS) })
  );

const dayIn = (timeZone: string, now: number) =>
  new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone,
    year: "numeric",
  }).format(now);

/** The calendar day in `timeZone`, or in UTC when it isn't one we know. */
export const localDay = (timeZone: string | undefined, now: number): string =>
  Result.getOrElse(
    Result.try(() => dayIn(timeZone ?? "UTC", now)),
    () => dayIn("UTC", now)
  );

/** The day's shuffle seed: the same wherever the deck is dealt. */
export const seedOfDay = (day: string): number =>
  // A seed has 31 bits.
  Math.floor(shuffleRank(0, day) / 2);

type Seen = Pick<CardDoc, "openedAt" | "revisitedAt" | "savedAt">;

export const lastSeenAt = (card: Seen): number =>
  Math.max(card.savedAt, card.openedAt ?? 0, card.revisitedAt ?? 0);

export const isDueRevisit = (card: Seen, now: number): boolean =>
  lastSeenAt(card) <= now - REVISIT_AFTER_MS;

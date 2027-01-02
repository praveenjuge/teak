import type { V1Result } from "@teak/api/operations";
import { Clock, Effect, Exit, Layer, Queue, Schedule, Semaphore } from "effect";
import type { ClientCard } from "../cardTypes";
import type { LibraryQuery } from "../librarySearch";
import { resource } from "../scoped";
import type { WaitingEdit } from "../waitingEdits";
import { holdsWorkInProgress } from "../workInProgress";
import { type CardRow, LibraryDb, libraryDatabaseLayer } from "./database";
import { keepSignedLinks } from "./links";
import {
  broughtChanges,
  gridCardOf,
  localAnswer,
  localOffset,
  matchLocal,
  pageOf,
} from "./query";
import {
  type BroughtCards,
  type LocalPageParam,
  setLocalLibrary,
} from "./reader";

// The local card library: every card outside Trash in the grid's shape, in
// IndexedDB and in memory, so lists, filters, sorts and a search's first
// matches take a few milliseconds. It reads the whole library once, then only
// what changed. It takes what it needs from the app as arguments, so its chunk
// doesn't split the app's own modules.

/** Raise to start every copy over, after the stored card shape changes. */
const SHAPE = 1;

/** Card changes past this are gone from the feed (it keeps 90 days). */
const FEED_DAYS_MS = 80 * 24 * 60 * 60 * 1000;

/** Signed file links last at least 7 days; refresh a card's after 6. */
const LINKS_FRESH_MS = 6 * 24 * 60 * 60 * 1000;

/** A read after this long without a catch-up starts one behind it. */
const CATCH_UP_AFTER_MS = 15_000;

/** How long a read after this app's own write waits for its changes. */
const WRITE_WAIT = "4 seconds";

/** Rows written at the same moment may commit a little out of order. */
const WATERMARK_SLACK_MS = 5000;

const PAGE = 100;

/** The most local matches shown while a search's server answer loads. */
const MATCHES_SHOWN = 200;

const INCLUDE_ALL = "content,metadata,processing";

export interface LocalLibraryOptions {
  /** The app's call to the `/v1` API (`appCall`). */
  readonly call: <Id extends "listCardChanges" | "listCards">(
    operationId: Id,
    input: { query: Record<string, unknown> }
  ) => Effect.Effect<V1Result<Id>, unknown>;
  /** Reads every library read the copy answers again. */
  readonly refresh: Effect.Effect<void>;
  readonly userId: string;
  /** The edits still to sync, a new array when they change. */
  readonly waitingEdits: () => readonly WaitingEdit[];
  /** A card as it is once the `edits` still to sync are in. */
  readonly withEdits: (
    card: ClientCard,
    edits: readonly WaitingEdit[]
  ) => ClientCard;
  /** Counts this app's writes, so a read after one reads the changes first. */
  readonly writeEpoch: () => number;
}

interface Kept {
  card: ClientCard;
  fetchedAt: number;
}

/** Keeps the copy, and answers from it, for as long as the Scope is open. */
export const followLocalLibrary = Effect.fnUntraced(function* (
  options: LocalLibraryOptions
) {
  const database = yield* Layer.build(libraryDatabaseLayer(options.userId));
  const kept = new Map<string, Kept>();
  let watermark = 0;
  let completeAt = 0;
  let sorted: ClientCard[] | undefined;
  const matchesByQuery = new Map<string, ClientCard[]>();
  let caughtUpAt = 0;
  let caughtUpEpoch = options.writeEpoch();
  let edits = options.waitingEdits();
  const oneAtATime = yield* Semaphore.make(1);

  const changedNow = () => {
    sorted = undefined;
    matchesByQuery.clear();
  };

  /** The cards as they show: the edits still to sync are only laid over. */
  const shownCard = ({ card }: Kept) => options.withEdits(card, edits);

  const cards = (): ClientCard[] => {
    sorted ??= [...kept.values()].map(shownCard);
    return sorted;
  };

  const matched = (query: LibraryQuery): ClientCard[] => {
    if (edits !== options.waitingEdits()) {
      edits = options.waitingEdits();
      changedNow();
    }
    const key = JSON.stringify(query);
    let found = matchesByQuery.get(key);
    if (!found) {
      found = matchLocal(cards(), query);
      matchesByQuery.set(key, found);
    }
    return found;
  };

  const saveSync = Effect.gen(function* () {
    const db = yield* LibraryDb;
    yield* db
      .from("sync")
      .upsert({ key: "sync", watermark, completeAt, shape: SHAPE });
  });

  /**
   * Keeps `items` and drops `gone`, in memory and in IndexedDB. Only the
   * feed moves the watermark: cards that came another way say nothing of
   * the changes before them.
   */
  const apply = (
    items: readonly ClientCard[],
    gone: readonly string[],
    fromFeed = false
  ) =>
    Effect.gen(function* () {
      if (items.length === 0 && gone.length === 0) {
        return false;
      }
      const now = yield* Clock.currentTimeMillis;
      const rows: CardRow[] = items.map((card) => {
        const before = kept.get(card.id);
        const next = gridCardOf(card);
        if (before === undefined || now - before.fetchedAt > LINKS_FRESH_MS) {
          return { id: card.id, fetchedAt: now, card: next };
        }
        const merged = keepSignedLinks(before.card as typeof next, next);
        return {
          id: card.id,
          fetchedAt: merged.keptAny ? before.fetchedAt : now,
          card: merged.value,
        };
      });
      for (const row of rows) {
        kept.set(row.id, {
          card: row.card as ClientCard,
          fetchedAt: row.fetchedAt,
        });
        // Never past this device's clock: a card stamped ahead of it would
        // otherwise hide changes made before that time.
        if (fromFeed) {
          watermark = Math.max(
            watermark,
            Math.min((row.card as ClientCard).updatedAt, now)
          );
        }
      }
      for (const id of gone) {
        kept.delete(id);
      }
      changedNow();
      const db = yield* LibraryDb;
      if (rows.length > 0) {
        yield* db.from("cards").upsertAll(rows);
      }
      for (const id of gone) {
        yield* db.from("cards").delete().equals(id);
      }
      return true;
    });

  /** Reads every change since `since`, page by page; whether any came. */
  const pull = (since: number) =>
    Effect.gen(function* () {
      let cursor: string | undefined;
      let changed = false;
      do {
        const page = yield* options.call("listCardChanges", {
          query: { since, limit: PAGE, ...(cursor ? { cursor } : {}) },
        });
        changed =
          (yield* apply(
            page.items as unknown as ClientCard[],
            page.deletedIds,
            true
          )) || changed;
        cursor = page.pageInfo.hasMore
          ? (page.pageInfo.nextCursor ?? undefined)
          : undefined;
      } while (cursor);
      return changed;
    });

  let waiting = new Map<string, ClientCard | null>();

  const takeWaiting = Effect.suspend(() => {
    const { gone, items } = broughtChanges((id) => kept.get(id)?.card, waiting);
    waiting = new Map();
    return apply(items, gone);
  });

  /** Takes the cards that were brought, in place of reading them. */
  const take = oneAtATime.withPermits(1)(
    Effect.gen(function* () {
      const changed = yield* takeWaiting;
      caughtUpAt = yield* Clock.currentTimeMillis;
      return changed;
    })
  );

  /** Reads what changed. What was brought shows even when that fails. */
  const catchUp = oneAtATime.withPermits(1)(
    Effect.gen(function* () {
      const epoch = options.writeEpoch();
      const took = yield* takeWaiting;
      const changed = yield* pull(Math.max(0, watermark - WATERMARK_SLACK_MS));
      caughtUpAt = yield* Clock.currentTimeMillis;
      caughtUpEpoch = epoch;
      if (changed) {
        yield* saveSync;
      }
      return took || changed;
    })
  );

  const kicks = yield* Queue.sliding<void>(1);
  let mustRead = false;
  const kick = () => {
    mustRead = true;
    Queue.offerUnsafe(kicks, undefined);
  };
  const changed = (brought?: BroughtCards) => {
    for (const [id, card] of brought ?? []) {
      waiting.set(id, card);
    }
    // After this app's own write its changes are read whole: a list that
    // reads next waits for them.
    if (!brought || options.writeEpoch() !== caughtUpEpoch) {
      kick();
    } else if (brought.size > 0) {
      Queue.offerUnsafe(kicks, undefined);
    }
  };

  /** Catch-ups behind reads and live changes, then the reads again. */
  const follow = Effect.forever(
    Effect.gen(function* () {
      yield* Queue.take(kicks);
      const reads = mustRead;
      mustRead = false;
      const news = yield* (reads ? catchUp : take).pipe(
        Effect.retry({ schedule: Schedule.exponential("2 seconds"), times: 3 }),
        Effect.orElseSucceed(() => false)
      );
      if (news) {
        yield* options.refresh;
      }
    })
  );

  /** Fresh signed links for the shown cards whose links are getting old. */
  const freshen = (shown: readonly ClientCard[]) =>
    Effect.gen(function* () {
      const old = (yield* Clock.currentTimeMillis) - LINKS_FRESH_MS;
      const ids = shown
        .filter((card) => (kept.get(card.id)?.fetchedAt ?? 0) < old)
        .map((card) => card.id);
      if (ids.length === 0) {
        return shown;
      }
      const answer = yield* options.call("listCards", {
        query: { id: ids, include: INCLUDE_ALL },
      });
      const fresh = answer.items as unknown as ClientCard[];
      const found = new Set(fresh.map((card) => card.id));
      yield* apply(
        fresh,
        ids.filter((id) => !found.has(id))
      );
      return shown.flatMap((card) => {
        const now = kept.get(card.id);
        return now ? [shownCard(now)] : [];
      });
    }).pipe(Effect.orElseSucceed(() => shown));

  const ready = () => completeAt > 0;

  const page = (query: LibraryQuery, param: LocalPageParam) => {
    if (!ready() || localAnswer(query) !== "whole") {
      return;
    }
    const offset = localOffset(param.cursor);
    if (offset === undefined) {
      return;
    }
    if (
      param.cursor === null &&
      navigator.onLine &&
      holdsWorkInProgress(pageOf(matched(query), 0, param.numItems).items)
    ) {
      // A card on it is still processing: the server's answer polls until
      // it settles, and the copy catches up when its change arrives. Offline
      // the copy answers: the page reads again on reconnecting.
      return;
    }
    return Effect.gen(function* () {
      if (options.writeEpoch() !== caughtUpEpoch) {
        // This app just wrote: show the server's answer to it, not ours.
        yield* catchUp.pipe(Effect.timeout(WRITE_WAIT), Effect.ignore);
      } else if (
        (yield* Clock.currentTimeMillis) - caughtUpAt >
        CATCH_UP_AFTER_MS
      ) {
        kick();
      }
      const answer = pageOf(matched(query), offset, param.numItems);
      return { ...answer, items: yield* freshen(answer.items) };
    }).pipe(
      Effect.withSpan("localLibrary.page"),
      Effect.provideContext(database)
    );
  };

  const matches = (query: LibraryQuery) =>
    ready() && localAnswer(query) === "first"
      ? matched(query).slice(0, MATCHES_SHOWN)
      : undefined;

  const answers = (query: LibraryQuery) =>
    ready() && localAnswer(query) === "whole";

  const caughtUp = catchUp.pipe(
    Effect.timeout(WRITE_WAIT),
    Effect.provideContext(database),
    Effect.asVoid
  );

  // Once: an opening that fails after this and runs again keeps its place.
  const register = yield* Effect.cached(
    resource(() =>
      setLocalLibrary({ answers, caughtUp, changed, matches, page })
    )
  );

  /** Opens the copy, or reads the whole library into a new one. */
  const open = Effect.gen(function* () {
    const db = yield* LibraryDb;
    const [sync] = yield* db.from("sync").select();
    const usable =
      sync !== undefined &&
      sync.shape === SHAPE &&
      sync.completeAt > 0 &&
      (yield* Clock.currentTimeMillis) - sync.completeAt < FEED_DAYS_MS;
    if (usable) {
      for (const row of yield* db.from("cards").select()) {
        kept.set(row.id, {
          card: row.card as ClientCard,
          fetchedAt: row.fetchedAt,
        });
      }
      watermark = sync.watermark;
      completeAt = sync.completeAt;
      changedNow();
      yield* register;
      kick();
      return;
    }
    yield* db.from("cards").clear;
    kept.clear();
    watermark = 0;
    const startedAt = yield* Clock.currentTimeMillis;
    yield* oneAtATime.withPermits(1)(pull(0));
    completeAt = startedAt;
    caughtUpAt = startedAt;
    yield* saveSync;
    yield* register;
    // Pages read from the server before now carry its cursors: read again.
    yield* options.refresh;
    kick();
  }).pipe(Effect.withSpan("localLibrary.open"));

  const opened = yield* open.pipe(
    Effect.retry({ schedule: Schedule.exponential("5 seconds"), times: 4 }),
    Effect.provideContext(database),
    Effect.exit
  );
  if (Exit.isFailure(opened)) {
    // No copy: the app reads from the server, as it always did.
    return yield* Effect.logWarning("Local library unavailable", opened);
  }
  return yield* Effect.provideContext(follow, database);
});

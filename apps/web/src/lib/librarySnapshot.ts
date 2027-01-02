import { CardListItem, CardsPageResponse } from "@teak/api/schemas/cards";
import { WEB_ONLY_ITEM_FIELDS } from "@teak/api/webOnly";
import { Clock, Effect, Option, PubSub, Record, Schema } from "effect";
import { inputOf } from "./appQueries";
import {
  type AppStore,
  hashKey,
  type Query,
  type QueryKey,
} from "./appStore/store";
import { idle } from "./idle";
import { cardQueries } from "./queries/cards";
import { storedKey } from "./storage";

const MAX_AGE_MS = 20 * 60_000;
const MAX_PAGES = 4;
const MAX_CHARS = 240_000;

const webOnlyFields = Record.fromIterableWith(WEB_ONLY_ITEM_FIELDS, (field) => [
  field,
  Schema.optionalKey(Schema.Unknown),
]);

/**
 * The public page with the web app's own keys too. Without them a note opens
 * from the snapshot in a rough reading, and changes when the server answers.
 */
const LibraryPage = Schema.Struct({
  ...CardsPageResponse.fields,
  items: Schema.Array(
    Schema.Struct({
      ...CardListItem.fields,
      ...webOnlyFields,
    })
  ),
});

const SnapshotPage = Schema.Struct({
  folder: Schema.NullOr(Schema.String),
  page: LibraryPage,
  updatedAt: Schema.Finite,
});

const snapshot = storedKey(
  "local",
  "teak:library-snapshot:v1",
  Schema.String.check(Schema.isMaxLength(MAX_CHARS)).pipe(
    Schema.decodeTo(
      Schema.fromJsonString(
        Schema.Struct({
          owner: Schema.String,
          pages: Schema.Array(SnapshotPage),
        })
      )
    )
  )
);

const pageQuery = (folder: string | null) =>
  cardQueries.search(folder ? { folderId: folder } : { excludePinned: true });

const snapshotFolder = (key: QueryKey): string | null | undefined => {
  if (key[0] !== "app" || key[1] !== "listLibraryCards") {
    return undefined;
  }
  const folder = (inputOf(key).query as { folder?: unknown } | undefined)
    ?.folder;
  const id = typeof folder === "string" && folder !== "" ? folder : null;
  return hashKey(key) === hashKey(pageQuery(id).queryKey) ? id : undefined;
};

const validPage = Schema.is(LibraryPage);

export const clearLibrarySnapshot = Effect.ignore(snapshot.remove);

type Page = typeof SnapshotPage.Type;

const freshAt = (now: number) => (page: Page) =>
  page.updatedAt <= now && now - page.updatedAt < MAX_AGE_MS;

/** The first page an answer holds, if it is one the snapshot keeps. */
const pageIn = ({ queryKey, state }: Query, updatedAt: number): Page[] => {
  const folder = snapshotFolder(queryKey);
  const page = (state.data as { pages?: unknown[] } | undefined)?.pages?.[0];
  return folder !== undefined && validPage(page)
    ? [{ folder, page, updatedAt }]
    : [];
};

/** Adds `pages` to what is saved for `owner`, as much as fits. */
const save = Effect.fnUntraced(function* (
  owner: string,
  pages: readonly Page[]
) {
  const saved = Option.getOrUndefined(yield* snapshot.read);
  // A different tab may have signed out or switched accounts.
  if (saved?.owner !== owner) {
    return;
  }
  const latest = new Map(pages.map((page) => [page.folder, page]));
  const fresh = freshAt(yield* Clock.currentTimeMillis);
  const kept = [
    ...latest.values(),
    ...saved.pages.filter((page) => !latest.has(page.folder) && fresh(page)),
  ]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_PAGES);
  while (kept.length > 0) {
    const value = { owner, pages: kept };
    if (JSON.stringify(value).length <= MAX_CHARS) {
      yield* Effect.ignore(snapshot.write(value));
      return;
    }
    kept.pop();
  }
});

/**
 * Fills the store with the first pages this browser kept for `owner`, then
 * keeps new ones, when the browser is idle, until the Scope closes.
 */
export const keepLibrarySnapshot = Effect.fnUntraced(function* (
  store: AppStore,
  owner: string
) {
  const current = Option.getOrUndefined(yield* snapshot.read);
  if (current?.owner === owner) {
    store.hydrate(
      current.pages
        .filter(freshAt(yield* Clock.currentTimeMillis))
        .slice(0, MAX_PAGES)
        .map((entry) => {
          const options = pageQuery(entry.folder);
          return {
            data: {
              pages: [entry.page],
              pageParams: [options.initialPageParam],
            },
            queryKey: options.queryKey,
            updatedAt: entry.updatedAt,
          };
        })
    );
  } else {
    yield* Effect.ignore(snapshot.write({ owner, pages: [] }));
  }

  const answers = yield* PubSub.subscribe(store.answers);
  const pagesIn = Effect.fnUntraced(function* (queries: readonly Query[]) {
    const now = yield* Clock.currentTimeMillis;
    return queries.flatMap((query) => pageIn(query, now));
  });
  yield* Effect.gen(function* () {
    const first = yield* pagesIn(yield* PubSub.takeAll(answers));
    if (first.length === 0) {
      return;
    }
    yield* idle();
    const since = yield* PubSub.takeUpTo(answers, Number.POSITIVE_INFINITY);
    yield* save(owner, [...first, ...(yield* pagesIn(since))]);
  }).pipe(Effect.forever, Effect.forkScoped);
});

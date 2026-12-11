import type { Id } from "@teak/api/appApi/model";
import { CardsPageResponse } from "@teak/api/schemas/cards";
import { Option, Schema } from "effect";
import { inputOf } from "./appQueries";
import { type AppStore, hashKey, type QueryKey } from "./appStore/store";
import { whenIdle } from "./lazyWithPreload";
import { cardQueries } from "./queries/cards";
import { readNow, removeNow, storedKey, writeNow } from "./storage";

const MAX_AGE_MS = 20 * 60_000;
const MAX_PAGES = 4;
const MAX_CHARS = 240_000;

const SnapshotPage = Schema.Struct({
  folder: Schema.NullOr(Schema.String),
  page: CardsPageResponse,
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
  cardQueries.search(
    folder ? { folderId: folder as Id<"folders"> } : { excludePinned: true }
  );

const snapshotFolder = (key: QueryKey): string | null | undefined => {
  if (key[0] !== "app" || key[1] !== "listLibraryCards") {
    return undefined;
  }
  const folder = (inputOf(key).query as { folder?: unknown } | undefined)
    ?.folder;
  const id = typeof folder === "string" && folder !== "" ? folder : null;
  return hashKey(key) === hashKey(pageQuery(id).queryKey) ? id : undefined;
};

const validPage = Schema.is(CardsPageResponse);

export const clearLibrarySnapshot = () => removeNow(snapshot);

/** Restore private data only after the API confirms the active account. */
export function keepLibrarySnapshot(
  store: AppStore,
  owner: string
): () => void {
  const current = Option.getOrUndefined(readNow(snapshot));
  const fresh = (page: typeof SnapshotPage.Type) =>
    page.updatedAt <= Date.now() && Date.now() - page.updatedAt < MAX_AGE_MS;
  if (current?.owner === owner) {
    store.hydrate(
      current.pages
        .filter(fresh)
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
    writeNow(snapshot, { owner, pages: [] });
  }

  const pending = new Map<string | null, typeof SnapshotPage.Type>();
  let cancelWrite: (() => void) | undefined;
  const save = () => {
    cancelWrite = undefined;
    const saved = Option.getOrUndefined(readNow(snapshot));
    // A different tab may have signed out or switched accounts.
    if (saved?.owner === owner) {
      const pages = [
        ...pending.values(),
        ...saved.pages.filter(
          (page) => !pending.has(page.folder) && fresh(page)
        ),
      ]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PAGES);
      while (pages.length > 0) {
        const value = { owner, pages };
        if (JSON.stringify(value).length <= MAX_CHARS) {
          writeNow(snapshot, value);
          break;
        }
        pages.pop();
      }
    }
    pending.clear();
  };
  const unsubscribe = store.subscribe((event) => {
    if (event.type !== "success") {
      return;
    }
    const folder = snapshotFolder(event.query.queryKey);
    if (folder === undefined) {
      return;
    }
    const page = (event.query.state.data as { pages?: unknown[] } | undefined)
      ?.pages?.[0];
    if (!validPage(page)) {
      return;
    }
    pending.set(folder, { folder, page, updatedAt: Date.now() });
    cancelWrite ??= whenIdle(save);
  });
  return () => {
    unsubscribe();
    cancelWrite?.();
  };
}

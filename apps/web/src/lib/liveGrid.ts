import type { LibraryChange } from "@teak/api/live";
import type { V1Result } from "@teak/api/operations";
import { Effect } from "effect";
import { appCall } from "./appApi";
import { writeState } from "./appQueryClient";
import type { AppStore, InfiniteData, QueryKey } from "./appStore/store";
import type { LibraryQuery } from "./librarySearch";

type Pages = InfiniteData<V1Result<"listLibraryCards">>;
const grid = ["app", "listLibraryCards"] as const;

const plainGrid = (key: QueryKey) => {
  const query = (key[2] as { query?: LibraryQuery } | undefined)?.query;
  return (
    query &&
    (!query.sort || query.sort === "newest") &&
    Object.keys(query).every((name) =>
      ["excludePinned", "gridPreview", "sort"].includes(name)
    )
  );
};

/** A loaded row can change without shifting page boundaries in the newest grid.
 * Unknown IDs, filtered lists and moves still need the authoritative pages. */
export const patchLiveGrid = (store: AppStore, change: LibraryChange) =>
  Effect.gen(function* () {
    const [id] = change.cardIds;
    if (
      !id ||
      change.resync ||
      change.tables.length ||
      change.cardIds.length !== 1
    ) {
      return;
    }
    const entry = store
      .findAll({ queryKey: grid })
      .find(
        (candidate) =>
          candidate.observers > 0 &&
          !candidate.reading &&
          candidate.updatedAt > 0 &&
          plainGrid(candidate.queryKey)
      );
    if (!entry) {
      return;
    }
    const { queryKey, generation } = entry;
    const data = store.getQueryData<Pages>(queryKey);
    const page = data?.pages.find((p) =>
      p.items.some((item) => item.id === id)
    );
    const previous = page?.items.find((item) => item.id === id);
    const before = writeState(queryKey);
    if (!(data && page && previous) || before.running) {
      return;
    }
    const card = yield* appCall("getCard", {
      params: { cardId: id },
      query: { includeTrashed: true },
    }).pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => null)
    );
    if (
      !card ||
      card.id !== id ||
      card.isDeleted ||
      card.isArchived ||
      card.isHidden ||
      card.isPinned !== previous.isPinned ||
      card.savedAt !== previous.savedAt ||
      card.updatedAt < previous.updatedAt ||
      card.type !== previous.type
    ) {
      return;
    }
    if (
      entry.generation !== generation ||
      !entry.updatedAt ||
      store.getQueryData<Pages>(queryKey) !== data ||
      writeState(queryKey).epoch !== before.epoch
    ) {
      return;
    }
    // Keep the grid's field set and image sizes. A new media URL or an
    // excerpt needs the grid serializer to supply the correct preview.
    if (
      previous.contentIsExcerpt ||
      (card.content?.length ?? 0) > 1200 ||
      card.thumbnailUrl !== previous.thumbnailUrl ||
      card.fileUrl !== previous.fileUrl ||
      card.linkPreviewImageUrl !== previous.linkPreviewImageUrl
    ) {
      return;
    }
    const row = {
      ...previous,
      ...Object.fromEntries(
        Object.entries(card).filter(([name]) => Object.hasOwn(previous, name))
      ),
    };
    store.setQueryData<Pages>(queryKey, {
      ...data,
      pages: data.pages.map((p) =>
        p === page
          ? {
              ...p,
              items: p.items.map((item) => (item === previous ? row : item)),
            }
          : p
      ),
    });
    return queryKey;
  });

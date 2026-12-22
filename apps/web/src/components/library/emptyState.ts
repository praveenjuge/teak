import { Schema } from "effect";
import type { NoResults } from "@/components/search/NoSearchResults";
import type { LibraryView } from "@/lib/libraryViews";
import type { MeaningSearch } from "@/lib/searchRequests";

/** What the library shows where its cards would be when it has none. */
export type Empty =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Failed" }
  | { readonly _tag: "MissingFolder" }
  | { readonly _tag: "SmartFolder"; readonly todo: boolean }
  | {
      readonly _tag: "Folder";
      readonly folderId: string;
      readonly hidden: boolean;
    }
  | {
      readonly _tag: "View";
      readonly hidden: boolean;
      readonly view: Exclude<LibraryView, "all">;
    }
  | { readonly _tag: "Library"; readonly hidden: boolean }
  | {
      readonly _tag: "Similar";
      readonly like: boolean;
      readonly outcome: MeaningSearch["outcome"];
    }
  | { readonly _tag: "NoResults"; readonly results: typeof NoResults.Type };

export const EmptySchema = Schema.declare(
  (value: unknown): value is Empty =>
    typeof value === "object" && value !== null && "_tag" in value
);

export interface EmptySource {
  /** The cards, or the folder they are in, couldn't be read. */
  readonly failed: boolean;
  /** Undefined while it loads, null when it's gone or the page has none. */
  readonly folder:
    | { readonly id: string; readonly kind: string }
    | null
    | undefined;
  readonly hasNoFilters: boolean;
  readonly hasNoSearchFilters: boolean;
  /** Cards here are out of sight, for their hidden tags. */
  readonly hidden: boolean;
  readonly inFolder: boolean;
  readonly loading: boolean;
  readonly results: typeof NoResults.Type;
  readonly showsArchive: boolean;
  /** A search by meaning alone: like a card, or by mood. */
  readonly similar: {
    readonly like: boolean;
    readonly outcome: MeaningSearch["outcome"];
  } | null;
  readonly vaultLoading: boolean;
  readonly view: LibraryView;
}

export const emptyOf = ({
  failed,
  folder,
  hasNoFilters,
  hasNoSearchFilters,
  hidden,
  inFolder,
  loading,
  results,
  showsArchive,
  similar,
  vaultLoading,
  view,
}: EmptySource): Empty => {
  if (failed) {
    return { _tag: "Failed" };
  }
  if (inFolder && folder === null) {
    return { _tag: "MissingFolder" };
  }
  if (loading) {
    return { _tag: "Loading" };
  }
  if (hasNoSearchFilters) {
    if (folder) {
      return folder.kind === "smart"
        ? { _tag: "SmartFolder", todo: results.todo }
        : { _tag: "Folder", folderId: folder.id, hidden };
    }
    if (view !== "all") {
      return { _tag: "View", hidden, view };
    }
    if (showsArchive) {
      return { _tag: "View", hidden, view: "archive" };
    }
  }
  if (hasNoFilters) {
    return vaultLoading ? { _tag: "Loading" } : { _tag: "Library", hidden };
  }
  return similar
    ? { _tag: "Similar", ...similar }
    : { _tag: "NoResults", results };
};

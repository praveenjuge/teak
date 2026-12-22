/** What the React `PageHeader` and Effect UI's `pageHeader` both draw. */
export const headerBar =
  "bg-background/85 data-[scrolled]:border-border sticky top-0 z-20 -mx-4 mb-3 border-b border-transparent px-4 backdrop-blur-md transition-colors duration-150";

// With a search on wide screens: title on the left, the search in a fixed
// middle slot, actions on the right, so the search sits in the same place on
// every page. Without one, or on phones, the pieces share one row and the
// title takes the room it needs.
export const headerRow = "relative flex h-13 items-center gap-2";
export const headerRowWithSearch =
  "sm:grid sm:grid-cols-[minmax(6rem,1fr)_minmax(0,36rem)_minmax(auto,1fr)] sm:gap-4";
export const headerStart =
  "flex min-w-0 flex-1 items-center gap-2 max-sm:contents";
export const headerActions =
  "flex items-center justify-end gap-2 max-sm:contents";

export const titleRow = "flex min-w-0 items-center gap-2 pr-2 max-sm:flex-1";
export const titleText = "min-w-0 truncate text-sm font-medium";
export const titleCount = "text-muted-foreground shrink-0 text-sm tabular-nums";

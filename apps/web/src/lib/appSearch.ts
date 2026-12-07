import type { CardType, VisualStyle } from "@teak/shared/constants";
import {
  EMPTY_SEARCH_URL_STATE,
  isSeededSort,
  type LibrarySort,
  parseColorParam,
  parseSearchUrlState,
  SEARCH_URL_PARAMS,
  type SearchUrlState,
  serializeSearchUrlState,
} from "./searchUrlState";

/**
 * The search params every signed-in page reads. The library's search is
 * typed; every other param (`card`, `addTo`, a share's text) stays the plain
 * string the URL carries. The router writes them back as they came:
 * `routerSearch.ts` joins a list with commas, so `type=link,image` and
 * `color=red,ff6b6b` read and write the same.
 */
export interface AppSearch {
  /** Color buckets and hex colors without `#`, as the URL names them. */
  color?: string[];
  /** The time filter's label, read again on load. */
  date?: string;
  q?: string;
  seed?: number;
  sort?: LibrarySort;
  style?: VisualStyle[];
  tag?: string;
  type?: CardType[];
  [param: string]: unknown;
}

const LIBRARY_PARAMS = new Set<string>(SEARCH_URL_PARAMS);
const UNSET = Object.fromEntries(
  SEARCH_URL_PARAMS.map((name) => [name, undefined])
);

// A param as the URL wrote it. The router also hands this the search a
// navigation built, whose lists and numbers are typed already.
const urlText = (value: unknown): string | undefined => {
  if (value === undefined || value === null) {
    return;
  }
  return Array.isArray(value) ? value.join(",") : String(value);
};

const typedSearch = (state: SearchUrlState): AppSearch => {
  const color = [
    ...(state.hues ?? []),
    ...(state.hexes ?? []).map((hex) => hex.slice(1).toLowerCase()),
  ];
  return {
    // Every library param, so one the URL holds but this search doesn't
    // name (`sort=random`) reads as unset: the router keeps the params a
    // validator leaves out.
    ...UNSET,
    ...(state.q ? { q: state.q } : {}),
    // Newest is the default unless it was picked over a search's Best
    // match; Best match is a search's default.
    ...((state.sort === "newest" && !state.sortPicked) ||
    state.sort === "relevance"
      ? {}
      : { sort: state.sort }),
    ...(state.seed === undefined ? {} : { seed: state.seed }),
    ...(state.types.length > 0 ? { type: state.types } : {}),
    ...(state.tag ? { tag: state.tag } : {}),
    ...(state.styles?.length ? { style: state.styles } : {}),
    ...(color.length > 0 ? { color } : {}),
    ...(state.date ? { date: state.date } : {}),
  };
};

/** The signed-in layout's `validateSearch`. */
export const validateAppSearch = (
  search: Record<string, unknown>
): AppSearch => {
  const params = new URLSearchParams();
  const others: AppSearch = {};
  for (const [name, value] of Object.entries(search)) {
    const text = urlText(value);
    if (text === undefined) {
      continue;
    }
    if (LIBRARY_PARAMS.has(name)) {
      params.set(name, text);
    } else {
      others[name] = text;
    }
  }
  return { ...others, ...typedSearch(parseSearchUrlState(params)) };
};

/** A param that isn't the library's search, such as `card`. */
export const textParam = (
  search: AppSearch,
  name: string
): string | undefined => {
  const value = search[name];
  return typeof value === "string" ? value : undefined;
};

/** The library's search as the screens work with it. */
export const searchUrlStateOf = (search: AppSearch): SearchUrlState => {
  const { hexes, hues } = parseColorParam(urlText(search.color) ?? null);
  const sort = search.sort ?? "newest";
  return {
    ...EMPTY_SEARCH_URL_STATE,
    q: search.q ?? "",
    sort,
    ...(search.sort === "newest" ? { sortPicked: true } : {}),
    ...(isSeededSort(sort) && search.seed !== undefined
      ? { seed: search.seed }
      : {}),
    tag: search.tag ?? "",
    types: search.type ?? [],
    ...(search.style?.length ? { styles: search.style } : {}),
    ...(hues.length > 0 ? { hues } : {}),
    ...(hexes.length > 0 ? { hexes } : {}),
    ...(search.date ? { date: search.date } : {}),
  };
};

/** `search` with the library's search replaced by `state`; the rest stays. */
export const withSearchUrlState = (
  search: AppSearch,
  state: SearchUrlState
): AppSearch => {
  const others = Object.fromEntries(
    Object.entries(search).filter(([name]) => !LIBRARY_PARAMS.has(name))
  );
  const query = serializeSearchUrlState(state);
  return {
    ...others,
    ...validateAppSearch(Object.fromEntries(new URLSearchParams(query))),
  };
};

/** The same params as `URLSearchParams`, as the URL writes them. */
export const appSearchParams = (search: AppSearch): URLSearchParams => {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    const text = urlText(value);
    if (text !== undefined) {
      params.set(name, text);
    }
  }
  return params;
};

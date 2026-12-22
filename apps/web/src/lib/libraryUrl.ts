import { CARD_PARAM } from "@teak/shared/webRoutes";

export const ADD_TO_FOLDER_PARAM = "addTo";

/**
 * A page's query string as `URLSearchParams` writes it, commas and all
 * (`type=link%2Cimage`). The server's router reads every address in this
 * spelling and redirects one that `stringifySearch` would write another way,
 * so a prettier one here redirects to itself forever.
 */
export const libraryQuery = (params: URLSearchParams): string =>
  params.toString();

/**
 * Respells the address bar's search the same way, before the router starts.
 * A link typed or shared as `?q=tag:design` or `?type=link,image` is the
 * same page, but the browser's router compares the raw text: it would
 * navigate to its own spelling before hydrating, drop the cards the server
 * streamed, and render the page again from scratch (React #418).
 */
export const respellAddress = (
  { hash, pathname, search }: Pick<Location, "hash" | "pathname" | "search">,
  history: Pick<History, "replaceState" | "state">
): void => {
  const query = libraryQuery(new URLSearchParams(search));
  const spelled = query ? `?${query}` : "";
  if (spelled !== search) {
    history.replaceState(history.state, "", `${pathname}${spelled}${hash}`);
  }
};

export const libraryHref = (
  pathname: string,
  params: URLSearchParams
): string => {
  const query = libraryQuery(params);
  return query ? `${pathname}?${query}` : pathname;
};

export const searchWithout = (
  search: string,
  ...names: string[]
): URLSearchParams => {
  const params = new URLSearchParams(search);
  for (const name of names) {
    params.delete(name);
  }
  return params;
};

export const cardHref = (
  cardId: string | null,
  pathname = "/",
  search = ""
): string => {
  const params = new URLSearchParams(search);
  if (cardId) {
    params.set(CARD_PARAM, cardId);
  } else {
    params.delete(CARD_PARAM);
  }
  return libraryHref(pathname, params);
};

export const addToFolderHref = (folderId: string): string =>
  libraryHref("/", new URLSearchParams({ [ADD_TO_FOLDER_PARAM]: folderId }));

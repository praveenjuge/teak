import { CARD_PARAM } from "@teak/shared/webRoutes";

export const ADD_TO_FOLDER_PARAM = "addTo";

export const libraryQuery = (params: URLSearchParams): string =>
  params.toString().replace(/%2C/g, ",");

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

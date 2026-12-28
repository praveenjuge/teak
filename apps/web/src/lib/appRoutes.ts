import { CHECKOUT_DONE_PARAM } from "@teak/shared/account/polarPlans";
import {
  APP_BASE_PATH,
  CARD_PARAM,
  SETTINGS_PATHS,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  TAGS_PATH,
} from "@teak/shared/web/webRoutes";
import { Schema } from "effect";
import * as Route from "effect/ui/Route";
import { ADD_TO_FOLDER_PARAM } from "./libraryUrl";
import { FOCUS_COMPOSER_PARAM } from "./libraryViews";
import { PSEUDO_LOCALE_PARAM } from "./locale";
import { SEARCH_URL_PARAMS } from "./searchUrlState";
import { SHARE_FILES_PARAM, SHARE_TEXT_FIELDS } from "./share/sharedContent";
import { TAGS_QUERY_PARAM } from "./tags";

/**
 * A page's search params, each the plain text the URL carries: what reads
 * one parses it (`appSearch.ts`), so a bad value never loses the rest. The
 * router follows and keeps only the params listed here, and writes them in
 * this order.
 */
const params = (...names: readonly string[]) => ({
  search: Object.fromEntries(
    [...names, PSEUDO_LOCALE_PARAM].map((name) => [
      name,
      Schema.optional(Schema.String),
    ])
  ),
});

const library = params(
  ...SEARCH_URL_PARAMS,
  ADD_TO_FOLDER_PARAM,
  FOCUS_COMPOSER_PARAM,
  ...SHARE_TEXT_FIELDS,
  SHARE_FILES_PARAM,
  CARD_PARAM
);
const plain = params();

/**
 * Every address under /app: the pages, and what only the Worker answers. An
 * address in neither is the 404 page.
 */
export const PageRoute = Route.union({
  Everything: Route.make("/", library),
  Favorites: Route.make("/favorites", library),
  Archive: Route.make("/archive", library),
  Trash: Route.make("/trash", library),
  Tags: Route.make(TAGS_PATH, params(TAGS_QUERY_PARAM)),
  Folder: Route.make("/f/:folderId", {
    ...library,
    params: { folderId: Schema.String },
  }),
  Account: Route.make(SETTINGS_PATHS.account, plain),
  Plan: Route.make(SETTINGS_PATHS.plan, params(CHECKOUT_DONE_PARAM)),
  Appearance: Route.make(SETTINGS_PATHS.appearance, plain),
  Integrations: Route.make(SETTINGS_PATHS.integrations, plain),
  Security: Route.make(SETTINGS_PATHS.security, plain),
  Data: Route.make(SETTINGS_PATHS.data, plain),
  OpenLink: Route.make("/open/:cardId", {
    ...plain,
    params: { cardId: Schema.String },
  }),
});

export const WorkerRoute = Route.union({
  Callback: Route.make("/callback"),
  SessionToken: Route.make("/session/token"),
  Share: Route.make("/share"),
  SignIn: Route.make(SIGN_IN_PATH),
  SignOut: Route.make("/session/sign-out"),
  SignUp: Route.make(SIGN_UP_PATH),
});

// With its slash, so the library stays at /app/: the service worker's scope.
export const ROUTES_BASE = `${APP_BASE_PATH}/`;
PageRoute.setBase(ROUTES_BASE);
WorkerRoute.setBase(ROUTES_BASE);

export type PageRoute = typeof PageRoute.Type;

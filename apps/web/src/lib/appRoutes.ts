import {
  APP_BASE_PATH,
  SETTINGS_PATHS,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  TAGS_PATH,
} from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Route from "effect/ui/Route";

/**
 * Every address under /app: the pages, and what only the Worker answers. An
 * address in neither is the 404 page.
 */
export const PageRoute = Route.union({
  Everything: Route.make("/"),
  Favorites: Route.make("/favorites"),
  Archive: Route.make("/archive"),
  Trash: Route.make("/trash"),
  Tags: Route.make(TAGS_PATH),
  Folder: Route.make("/f/:folderId", { params: { folderId: Schema.String } }),
  Account: Route.make(SETTINGS_PATHS.account),
  Plan: Route.make(SETTINGS_PATHS.plan),
  Appearance: Route.make(SETTINGS_PATHS.appearance),
  Integrations: Route.make(SETTINGS_PATHS.integrations),
  Security: Route.make(SETTINGS_PATHS.security),
  Data: Route.make(SETTINGS_PATHS.data),
  OpenLink: Route.make("/open/:cardId", { params: { cardId: Schema.String } }),
});

export const WorkerRoute = Route.union({
  Callback: Route.make("/callback"),
  Session: Route.make("/session"),
  SessionToken: Route.make("/session/token"),
  Share: Route.make("/share"),
  SignIn: Route.make(SIGN_IN_PATH),
  SignOut: Route.make("/session/sign-out"),
  SignUp: Route.make(SIGN_UP_PATH),
});

PageRoute.setBase(APP_BASE_PATH);
WorkerRoute.setBase(APP_BASE_PATH);

import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import type { PageRoute } from "@/lib/appRoutes";
import type { Translations } from "@/lib/i18n";
import { type LibraryView, libraryViewLabel } from "@/lib/libraryViews";
import { loadPart } from "@/lib/loadPart";
import { pageTitle } from "@/lib/pageTitle";
import type { SettingsSectionId } from "@/lib/settingsSections";
import { SETTINGS_PAGES } from "./settingsPages";

/**
 * The app's pages, each in its own file that loads with the first visit to
 * it. The server names those files in the page it sends (`pageModules`), so
 * the browser fetches them alongside the app's own.
 */
export const LibraryPage = Component.lazy("LibraryScreen", () =>
  loadPart(
    () => import("@/screens/LibraryScreen"),
    (m) => m.LibraryScreen
  )
);
export const TagsPage = Component.lazy("TagsScreen", () =>
  loadPart(
    () => import("@/screens/TagsScreen"),
    (m) => m.TagsScreen
  )
);
export const OpenLinkPage = Component.lazy("OpenLinkScreen", () =>
  loadPart(
    () => import("@/screens/OpenLinkScreen"),
    (m) => m.OpenLinkScreen
  )
);
export const SettingsPage = Component.lazy("SettingsScreen", () =>
  loadPart(
    () => import("@/screens/SettingsScreen"),
    (m) => m.SettingsScreen
  )
);

type Tag = PageRoute["_tag"];

/** The view a library route shows; a folder shows its own cards. */
export const LIBRARY_ROUTES = {
  Archive: "archive",
  Everything: "all",
  Favorites: "favorites",
  Folder: "all",
  Trash: "trash",
} as const satisfies Partial<Record<Tag, LibraryView>>;

export const SETTINGS_ROUTES = {
  Account: "account",
  Appearance: "appearance",
  Data: "data",
  Integrations: "integrations",
  Plan: "plan",
  Security: "security",
} as const satisfies Partial<Record<Tag, SettingsSectionId>>;

const SETTINGS_MODULES: Record<SettingsSectionId, string> = {
  account: "AccountSettings",
  appearance: "AppearanceSettings",
  data: "DataSettings",
  integrations: "IntegrationsSettings",
  plan: "PlanSettings",
  security: "SecuritySettings",
};

const libraryViewOf = (tag: Tag) =>
  tag in LIBRARY_ROUTES
    ? LIBRARY_ROUTES[tag as keyof typeof LIBRARY_ROUTES]
    : undefined;
const settingsOf = (tag: Tag) =>
  tag in SETTINGS_ROUTES
    ? SETTINGS_ROUTES[tag as keyof typeof SETTINGS_ROUTES]
    : undefined;

const partsOf = (tag: Tag) => {
  if (libraryViewOf(tag)) {
    return [LibraryPage];
  }
  const section = settingsOf(tag);
  if (section) {
    return [SettingsPage, SETTINGS_PAGES[section]];
  }
  return [tag === "Tags" ? TagsPage : OpenLinkPage];
};

/** Loads a page's code, once; it shows its skeleton meanwhile. */
export const loadPage = ({ _tag }: PageRoute): Effect.Effect<void> =>
  Effect.forEach(
    partsOf(_tag),
    (part) => Effect.promise(() => part.preload()),
    { concurrency: "unbounded", discard: true }
  );

/** The files `loadPage` loads, by the route's name. */
export const pageModules = (tag: Tag): readonly string[] => {
  if (libraryViewOf(tag)) {
    return ["src/screens/LibraryScreen.ts"];
  }
  const settings = settingsOf(tag);
  if (settings) {
    return [
      "src/screens/SettingsScreen.ts",
      `src/components/settings/${SETTINGS_MODULES[settings]}.ts`,
    ];
  }
  return [`src/screens/${tag === "Tags" ? "TagsScreen" : "OpenLinkScreen"}.ts`];
};

/** The tab's title, until a page that knows better names itself. */
export const routeTitle = ({ _tag }: PageRoute, i18n: Translations) => {
  const section = settingsOf(_tag);
  if (section) {
    const t = i18n.t("settings.header");
    return pageTitle(
      section === "account"
        ? t("title")
        : t("subpageTitle", { page: i18n.t("settings.nav")(section) })
    );
  }
  switch (_tag) {
    case "Everything":
      return pageTitle();
    case "Folder":
      return pageTitle(i18n.t("screens.cards")("folderTitle"));
    case "Tags":
      return pageTitle(i18n.t("screens.tags")("title"));
    case "OpenLink":
      return pageTitle("Opening link");
    default:
      return pageTitle(
        libraryViewLabel(
          LIBRARY_ROUTES[_tag as keyof typeof LIBRARY_ROUTES],
          i18n.t("lib.libraryViews")
        )
      );
  }
};

export const isLibraryRoute = (
  route: PageRoute
): route is Extract<PageRoute, { _tag: keyof typeof LIBRARY_ROUTES }> =>
  libraryViewOf(route._tag) !== undefined;
export const isSettingsRoute = (
  route: PageRoute
): route is Extract<PageRoute, { _tag: keyof typeof SETTINGS_ROUTES }> =>
  settingsOf(route._tag) !== undefined;

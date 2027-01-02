import { TAGS_PATH } from "@teak/shared/web/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Search } from "vadivam";
import { CardsGrid } from "@/components/feedback/CardSkeleton";
import { searchFieldClassName } from "@/components/search/searchFieldClass";
import { Icon } from "@/components/ui/Icon";
import { folderIdForPath } from "@/lib/folders";
import { I18n, type Translations } from "@/lib/i18n";
import {
  libraryViewForPath,
  libraryViewLabel,
  libraryViewSearchPlaceholder,
} from "@/lib/libraryViews";
import { Pathname } from "@/lib/navigation";
import { isSettingsPath } from "@/lib/settingsSections";
import { SettingsPageSkeleton } from "../settings/SettingsPageSkeleton";
import { SidebarToggleButton } from "../sidebar/SidebarToggle";
import { pageHeader, pageTitle, Scrolled } from "./effectPageHeader";

const titleFor = (pathname: string, i18n: Translations) => {
  const view = libraryViewForPath(pathname);
  if (view) {
    return libraryViewLabel(view, i18n.t("lib.libraryViews"));
  }
  if (pathname === TAGS_PATH) {
    return i18n.t("appShell.skeleton")("tags");
  }
  return folderIdForPath(pathname) ? i18n.t("appShell.skeleton")("folder") : "";
};

/**
 * The page skeleton for the current path: a library view, a folder or Tags
 * (title, search field and grid), or Settings. The loading shell shows it,
 * and a streamed library page shows it until its cards arrive.
 */
export const PathPageSkeleton = Html.component({
  name: "PathPageSkeleton",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n, pathname: Pathname, scrolled: Scrolled },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { i18n, pathname, scrolled } = h.reads;
    if (isSettingsPath(pathname)) {
      return h.div
        .class("no-box")
        .children(SettingsPageSkeleton(h, { key: "settings", props: {} }));
    }
    const view = libraryViewForPath(pathname);
    return h.div.class("no-box").children(
      pageHeader(h, {
        leading: SidebarToggleButton(h, {
          key: "sidebar",
          props: { class: "flush-start" },
        }),
        scrolled,
        search:
          view &&
          h.div
            .attr("aria-hidden", "true")
            .class("page-skeleton-search")
            .children(
              h.div.class(searchFieldClassName).children(
                Icon(h, Search, {
                  class: "icon-md muted no-shrink",
                }),
                h.span
                  .class("page-skeleton-search-label")
                  .children(
                    libraryViewSearchPlaceholder(
                      view,
                      i18n.t("lib.libraryViews")
                    )
                  )
              )
            ),
        title: pageTitle(h, titleFor(pathname, i18n)),
      }),
      h.div
        .class("page-body")
        .children(CardsGrid(h, { key: "cards", props: {} }))
    );
  },
});

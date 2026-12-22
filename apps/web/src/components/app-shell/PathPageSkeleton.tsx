import { TAGS_PATH } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Search } from "vadivam";
import { CardsGrid } from "@/components/feedback/CardSkeleton";
import { searchFieldClassName } from "@/components/search/searchFieldClass";
import { EffectView } from "@/components/ui/EffectView";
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

const Skeleton = Html.component({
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
        .class("contents")
        .children(SettingsPageSkeleton(h, { key: "settings", props: {} }));
    }
    const view = libraryViewForPath(pathname);
    return h.div.class("contents").children(
      pageHeader(h, {
        leading: SidebarToggleButton(h, {
          key: "sidebar",
          props: { class: "-ml-2" },
        }),
        scrolled,
        search:
          view &&
          h.div
            .attr("aria-hidden", "true")
            .class("relative min-w-0 flex-1 max-sm:hidden")
            .children(
              h.div.class(searchFieldClassName).children(
                Icon(h, Search, {
                  class: "text-muted-foreground size-4 shrink-0",
                }),
                h.span
                  .class("text-muted-foreground truncate px-0.5 text-sm")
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
      CardsGrid(h, { key: "cards", props: {} })
    );
  },
});

/**
 * The page skeleton for the current path: a library view, a folder or Tags
 * (title, search field and grid), or Settings. The loading shell shows it,
 * and a streamed library page shows it until its cards arrive.
 */
export const PathPageSkeleton = () => (
  <EffectView component={Skeleton} props={{}} />
);

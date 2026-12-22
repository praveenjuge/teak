import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { ChevronRight } from "vadivam";
import type { Translations } from "@/lib/i18n";
import { settingsSectionForPath } from "@/lib/settingsSections";
import { titleRow, titleText } from "../app-shell/pageHeaderStyles";
import { Icon } from "../ui/Icon";

/** "Settings", or "Settings > Security" on a page under it. */
export const settingsTitle = <M>(
  h: Html.H<M>,
  i18n: Translations,
  pathname: string,
  /** Draws "Settings" where it leads back to Account. */
  back: (title: string) => View.Input<M> = (title) => title
) => {
  const t = i18n.t("settings");
  const title = t("header.title");
  const id = settingsSectionForPath(pathname)?.id ?? "account";
  return h.div.class(titleRow).children(
    h.h1
      .attr("dir", "auto")
      .class(titleText)
      .children(
        id === "account"
          ? title
          : h.span.class("flex min-w-0 items-center gap-2").children(
              h.span
                .class("text-muted-foreground shrink-0")
                .children(back(title)),
              Icon(h, ChevronRight, {
                class: "text-muted-foreground size-3.5 shrink-0",
              }),
              h.span
                .attr("aria-current", "page")
                .class("truncate")
                .children(t(`nav.${id}`))
            )
      )
  );
};

import "./settings.css";
import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { Icon } from "../ui/Icon";

/** One line of a Settings card; `labelId` makes its label the card's heading. */
export function dataRow<M>(
  h: Html.H<M>,
  {
    icon,
    label,
    labelId,
    description,
    action,
  }: {
    icon?: View.Input<M>;
    label: View.Input<M>;
    labelId?: string;
    description?: View.Input<M>;
    action: View.Input<M>;
  }
) {
  const labelClass = "settings-label";
  return h.div
    .attr("data-slot", "settings-row")
    .class("settings-row")
    .children(
      h.div
        .class("settings-row-main")
        .children(
          icon,
          h.div
            .class("grows")
            .children(
              labelId
                ? h.h3.attr("id", labelId).class(labelClass).children(label)
                : h.div.class(labelClass).children(label),
              description &&
                h.div.class("settings-detail").children(description)
            )
        ),
      h.div.class("settings-row-action").children(action)
    );
}

/** A row's icon, plain and muted. */
export function rowIcon<M>(h: Html.H<M>, icon: Parameters<typeof Icon>[1]) {
  return h.span
    .attr("aria-hidden", "true")
    .class("settings-icon")
    .children(Icon(h, icon, { class: "icon-md" }));
}

/** A card named by the row or caption whose id is `${id}-title`. */
export function settingsCard<M, R = never>(
  h: Html.H<M>,
  id: string,
  ...children: View.Input<M, R>[]
) {
  return h.section
    .attrs({
      id,
      "aria-labelledby": `${id}-title`,
      "data-slot": "settings-section",
    })
    .class("settings-section")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class("settings-group")
        .children(...children)
    );
}

/** A card under a caption, with an optional link or button beside it. */
export function settingsList<M, R = never>(
  h: Html.H<M>,
  { id, title, action }: { id: string; title: string; action?: View.Input<M> },
  ...children: View.Input<M, R>[]
) {
  return h.section
    .attrs({
      id,
      "aria-labelledby": `${id}-title`,
      "data-slot": "settings-section",
    })
    .class("plan-upgrade")
    .children(
      h.div
        .class("plan-caption")
        .children(
          h.h3
            .attr("id", `${id}-title`)
            .class("plan-caption-title")
            .children(title),
          action
        ),
      h.div
        .attr("data-slot", "settings-group")
        .class("settings-group")
        .children(...children)
    );
}

/** An app's own logo on a white tile, so it reads in dark mode too. */
export const logoTile = <M>(h: Html.H<M>, src: string) =>
  h.span
    .attr("aria-hidden", "true")
    .class("app-row-tile")
    .children(
      h.img
        .attrs({ src, alt: "", width: "18", height: "18" })
        .class("app-row-logo")
    );

export function listSkeleton<M>(h: Html.H<M>, label: string, rows = 2) {
  const bar = (width: string) => h.span.class("settings-skeleton-bar", width);
  const row = () =>
    h.div
      .class("connection-row")
      .children(
        h.span
          .class("settings-skeleton-text")
          .children(
            bar("settings-skeleton-title"),
            bar("settings-skeleton-detail")
          )
      );
  return h.div.attrs({ "aria-busy": "true", role: "status" }).children(
    h.span.class("visually-hidden").children(label),
    h.div
      .attr("aria-hidden", "true")
      .class("settings-lines")
      .children(Array.from({ length: rows }, row))
  );
}

/** The item that takes a removed one's place, or the last; none if empty. */
export const neighborOf = <Item extends { readonly id: string }>(
  items: readonly Item[],
  id: string
): Item | undefined => {
  const at = items.findIndex((item) => item.id === id);
  const left = items.filter((item) => item.id !== id);
  return left[Math.min(Math.max(at, 0), left.length - 1)];
};

export function settingsPage<M, R = never>(
  h: Html.H<M>,
  title: string,
  ...sections: View.Input<M, R>[]
) {
  return h.div
    .class("no-box")
    .children(
      h.h2.class("settings-title").children(title),
      h.div.class("settings-sections").children(...sections)
    );
}

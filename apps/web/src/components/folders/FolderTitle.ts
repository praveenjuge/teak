import { FOLDER_COLORS } from "@teak/shared/cards/folders";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { FolderSearch, Pencil } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import { FOLDER_DOT_CLASSES, FOLDER_ICON_CLASSES } from "../../lib/folders";

const Edit = Schema.TaggedStruct("Edit", {});
/** Null when it's gone, undefined until it's known. */
export const TitleFolder = Schema.NullOr(
  Schema.Struct({
    cardCount: Schema.NullOr(Schema.Number),
    color: Schema.NullOr(Schema.Literals(FOLDER_COLORS)),
    kind: Schema.Literals(["manual", "smart"]),
    name: Schema.String,
  })
);

/** A folder's name over its page, with what edits it. */
export const FolderTitle = Html.component({
  name: "FolderTitle",
  props: Schema.Struct({ folder: Schema.optional(TitleFolder) }),
  model: Schema.Null,
  message: Edit,
  events: Edit,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { folder } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("screens.cards");
    const smart = folder?.kind === "smart";
    const count = folder?.cardCount ?? 0;
    const palette = smart ? FOLDER_ICON_CLASSES : FOLDER_DOT_CLASSES;
    const defaultTone = smart ? "muted" : "dot-empty";
    const p = {
      color: folder?.color ? palette[folder.color] : defaultTone,
      count: folder && !smart ? count.toLocaleString(i18n.intl) : null,
      edit: folder ? t(smart ? "editSearch" : "editFolder") : null,
      name:
        folder?.name ?? t(folder === null ? "folderNotFound" : "folderTitle"),
      smart,
      suffix: smart
        ? t("smartFolderSuffix")
        : t("folderCardCountSuffix", { count }),
    };
    const suffix = h.span.class("visually-hidden").children(p.suffix);
    return h.div.class("page-title-row").children(
      p.edit &&
        (p.smart
          ? Icon(h, FolderSearch, { class: `icon-md no-shrink ${p.color}` })
          : h.span
              .attr("aria-hidden", "true")
              .class("folder-title-dot", p.color)),
      h.h1
        .attr("dir", "auto")
        .class("row-title can-shrink")
        .children(
          p.edit ? h.span.attr("title", p.name).children(p.name) : p.name,
          p.smart && suffix
        ),
      p.count &&
        h.span.class("note tabular no-shrink").children(p.count, suffix),
      p.edit &&
        h.button
          .attrs({
            type: "button",
            "aria-label": p.edit,
            title: p.edit,
            "data-slot": "button",
          })
          .class(
            buttonVariants({
              size: "icon",
              variant: "ghost",
              className: "folder-title-edit",
            })
          )
          .on("click", Edit.make({}))
          .children(Icon(h, Pencil, { class: "icon-sm" }))
    );
  },
});

import { FOLDER_COLORS } from "@teak/shared/folders";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { FolderSearch, Pencil } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_ICON_CLASSES,
  type FolderSummary,
} from "../../lib/folders";

const Edit = Schema.TaggedStruct("Edit", {});
const Title = Html.component({
  name: "FolderTitle",
  props: Schema.Struct({
    /** Null when it's gone, undefined until it's known. */
    folder: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          cardCount: Schema.NullOr(Schema.Number),
          color: Schema.NullOr(Schema.Literals(FOLDER_COLORS)),
          kind: Schema.Literals(["manual", "smart"]),
          name: Schema.String,
        })
      )
    ),
  }),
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
    const defaultTone = smart
      ? "text-muted-foreground"
      : "border-muted-foreground/50 border-[1.5px]";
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
    const suffix = h.span.class("sr-only").children(p.suffix);
    return h.div
      .class("flex min-w-0 items-center gap-2 pr-2 max-sm:flex-1")
      .children(
        p.edit &&
          (p.smart
            ? Icon(h, FolderSearch, { class: `size-4 shrink-0 ${p.color}` })
            : h.span
                .attr("aria-hidden", "true")
                .class("size-2 inline-block shrink-0 rounded-full", p.color)),
        h.h1
          .attr("dir", "auto")
          .class("min-w-0 truncate text-sm font-medium")
          .children(
            p.edit ? h.span.attr("title", p.name).children(p.name) : p.name,
            p.smart && suffix
          ),
        p.count &&
          h.span
            .class("text-muted-foreground shrink-0 text-sm tabular-nums")
            .children(p.count, suffix),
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
                className: "text-muted-foreground size-7 shrink-0",
              })
            )
            .on("click", Edit.make({}))
            .children(Icon(h, Pencil, { class: "size-3.5" }))
      );
  },
});

export function FolderPageTitle({
  folder,
  onEditFolder,
  onEditSearch,
}: {
  folder: FolderSummary | null | undefined;
  onEditFolder: () => void;
  onEditSearch: () => void;
}) {
  return (
    <EffectView
      component={Title}
      onEmit={folder?.kind === "smart" ? onEditSearch : onEditFolder}
      props={{ folder }}
    />
  );
}

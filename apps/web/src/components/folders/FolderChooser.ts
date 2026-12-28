import { MAX_FOLDERS_PER_CARD } from "@teak/shared/cards/folders";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import { Dialog } from "effect/ui/kit/Dialog";
import { step } from "effect/ui/kit/ListNavigation";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, Plus, Search, X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { dataOf } from "@/lib/appStore/store";
import { CreateFolder, Folders } from "@/lib/folderCommands";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_NAME_INPUT_MAX_LENGTH,
  type FolderSummary,
  filterFolders,
  manualFolders,
  newFolderOption,
} from "@/lib/folders";
import { I18n, type Translations } from "@/lib/i18n";
import { translateErrorKey } from "@/lib/serverErrors";

// One chooser is on the page at a time.
const LIST_ID = "folder-chooser";

const Message = UiSchema.TaggedEnum({
  Answered: {
    error: Schema.NullOr(Schema.String),
    folder: Schema.NullOr(
      Schema.Struct({ id: Schema.String, name: Schema.String })
    ),
  },
  ClickedClose: {},
  ClickedCreate: {},
  ClickedFolder: { id: Schema.String },
  Highlighted: { index: Schema.Number },
  Moved: {},
  Typed: { value: Schema.String },
});
const Event = UiSchema.TaggedEnum({
  /** A folder of the list, or one just made for the typed name. */
  Chose: { id: Schema.String, name: Schema.String },
  Close: {},
});
const Props = Schema.Struct({
  /** The card's folders, for a checklist; null to pick one folder. */
  checked: Schema.NullOr(Schema.Array(Schema.String)),
  description: Schema.String,
  /** Why the last change wasn't saved. */
  error: Schema.NullOr(Schema.String),
  /** A folder left out of the list. */
  except: Schema.NullOr(Schema.String),
  title: Schema.String,
});
const Model = Schema.Struct({
  active: Schema.Number,
  creating: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  query: Schema.String,
});

const listed = (
  folders: readonly FolderSummary[] | undefined,
  query: string,
  except: string | null
) =>
  filterFolders(manualFolders(folders ?? []), query).filter(
    ({ id }) => id !== except
  );

const dataFrom = (
  { active, creating, error, query }: typeof Model.Type,
  props: typeof Props.Type,
  folders: readonly FolderSummary[] | undefined,
  i18n: Translations
) => {
  const t = i18n.t("folders.list");
  const name = query.trim();
  const option = newFolderOption(folders, name);
  const shown = listed(folders, query, props.except);
  const none = name ? t("noMatch") : t("noFolders");
  const create = option === "create" ? t("createNamed", { name }) : null;
  return {
    active: active < shown.length + Number(create !== null) ? active : 0,
    busy: creating,
    checklist: props.checked !== null,
    close: i18n.t("ui")("close"),
    create,
    description: props.description,
    empty: folders ? none : t("loading"),
    error:
      error ??
      props.error ??
      (option === "limit"
        ? translateErrorKey(i18n.t("errors"), "folders.TOO_MANY_FOLDERS")
        : null),
    folders: shown.map((folder) => ({
      checked: props.checked?.includes(folder.id) ?? false,
      color: folder.color
        ? FOLDER_DOT_CLASSES[folder.color]
        : "border-muted-foreground/50 border-[1.5px]",
      count: folder.cardCount ?? 0,
      id: folder.id,
      name: folder.name,
    })),
    label: t("listLabel"),
    placeholder: t("searchPlaceholder"),
    query,
    search: t("searchLabel"),
    title: props.title,
  };
};
type H = Html.H<typeof Message.Type>;
type Data = ReturnType<typeof dataFrom>;

const activeOption = Html.ref("ActiveFolder", "button");
const optionId = (index: number) => `${LIST_ID}-option-${index}`;

function keyAction(p: Data, { key, composing }: Html.KeyPayload) {
  if (composing) {
    return;
  }
  const count = p.folders.length + Number(p.create !== null);
  if (!p.checklist && count > 0 && (key === "ArrowDown" || key === "ArrowUp")) {
    return Message.Highlighted({
      index: step(p.active, count - 1, key === "ArrowDown" ? 1 : -1),
    });
  }
  if (key !== "Enter") {
    return;
  }
  const folder =
    p.checklist && p.folders.length !== 1 ? undefined : p.folders[p.active];
  if (folder) {
    return Message.ClickedFolder({ id: folder.id });
  }
  return p.create && !p.busy ? Message.ClickedCreate() : undefined;
}

function search(h: H, p: Data) {
  const input = h.input
    .attrs({
      "data-slot": "input",
      "aria-label": p.search,
      placeholder: p.placeholder,
      maxlength: String(FOLDER_NAME_INPUT_MAX_LENGTH),
    })
    .class(
      "selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 flex h-11 w-full min-w-0 rounded-none border-0 bg-transparent py-1 pr-3 pl-11 text-base shadow-none outline-none focus-visible:ring-0 md:text-sm"
    )
    .value(p.query)
    .on("input", ({ value }) => Message.Typed({ value }))
    .on("keydown", (event) => keyAction(p, event), { preventDefault: true });
  if (p.checklist) {
    return input;
  }
  const combo = input.attrs({
    "aria-autocomplete": "list",
    "aria-controls": LIST_ID,
    "aria-expanded": "true",
    role: "combobox",
  });
  return p.folders.length || p.create
    ? combo.attr("aria-activedescendant", optionId(p.active))
    : combo;
}

function choice(
  h: H,
  p: Data,
  index: number,
  folder?: Data["folders"][number]
) {
  const active = index === p.active;
  const base = h.button
    .attr("type", "button")
    .class(
      "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none"
    )
    .disabled(!folder && p.busy)
    .on(
      "click",
      folder
        ? Message.ClickedFolder({ id: folder.id })
        : Message.ClickedCreate()
    );
  const button = p.checklist
    ? base.class("hover:bg-accent focus-visible:bg-accent")
    : (active ? base.ref(activeOption) : base)
        .attrs({
          id: optionId(index),
          role: "option",
          "aria-selected": active ? "true" : "false",
          tabindex: "-1",
        })
        .class(active && "bg-accent text-accent-foreground")
        .on("pointerenter", ({ pointerType }) =>
          pointerType === "mouse" ? Message.Highlighted({ index }) : undefined
        );
  const name = h.span.class("min-w-0 flex-1 truncate");
  if (!folder) {
    return button.children(
      Icon(h, Plus, { class: "text-muted-foreground size-4" }),
      name.children(p.create)
    );
  }
  const dot = h.span
    .attr("aria-hidden", "true")
    .class("inline-block size-2.5 shrink-0 rounded-full", folder.color);
  const label = name.attr("title", folder.name).children(folder.name);
  if (!p.checklist) {
    return button.children(
      dot,
      label,
      h.span
        .class("text-muted-foreground text-xs tabular-nums")
        .children(String(folder.count))
    );
  }
  return button
    .attr("aria-pressed", folder.checked ? "true" : "false")
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
          folder.checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-input"
        )
        .children(folder.checked && Icon(h, Check, { class: "size-3" })),
      dot,
      label
    );
}

function options(h: H, p: Data) {
  const rows = p.folders.map((folder, index) => choice(h, p, index, folder));
  if (p.create) {
    rows.push(choice(h, p, p.folders.length));
  }
  const list = (p.checklist ? h.ul : h.div.attr("role", "listbox"))
    .attrs({ id: LIST_ID, "aria-label": p.label })
    .class("max-h-72 overflow-y-auto p-1.5");
  if (!rows.length) {
    return list.children(
      (p.checklist ? h.li : h.p)
        .class("text-muted-foreground px-3 py-6 text-center text-sm")
        .children(p.empty)
    );
  }
  return list.children(
    p.checklist ? rows.map((row) => h.li.children(row)) : rows
  );
}

function dialog(h: H, p: Data) {
  return Dialog(h, {
    props: { open: true },
    onEmit: {
      RequestedClose: () => Message.ClickedClose(),
      RequestedOpen: () => undefined,
      Settled: () => undefined,
    },
    view: (d) => {
      const header = h.div
        .attr("data-slot", "dialog-header")
        .class("flex flex-col gap-2 px-5 pt-5 pb-3 text-center sm:text-left")
        .children(
          d
            .title(
              h.h2
                .attr("data-slot", "dialog-title")
                .class("pr-8 text-lg/none font-semibold")
            )
            .children(p.title),
          d
            .description(
              h.p
                .attr("data-slot", "dialog-description")
                .class(
                  "text-muted-foreground text-sm",
                  !p.checklist && "sr-only"
                )
            )
            .children(p.description)
        );
      const field = h.div.class("relative border-y").children(
        Icon(h, Search, {
          class:
            "text-muted-foreground pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2",
        }),
        d.initialFocus(search(h, p))
      );
      const close = d
        .close(
          h.button
            .attrs({ "aria-label": p.close, "data-slot": "dialog-close" })
            .class(
              "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
            )
        )
        .children(Icon(h, X, { class: "size-4" }));
      const popup = d
        .popup(
          h.div
            .attr("data-slot", "dialog-content")
            .class(
              dialogPopup,
              "grid max-h-[90dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-sm"
            )
        )
        .children(
          header,
          field,
          options(h, p),
          p.error &&
            h.p
              .attr("role", "alert")
              .class("text-destructive border-t px-5 py-3 text-sm")
              .children(p.error),
          close
        );
      return h.div
        .class("contents")
        .children(
          d
            .portal(h.div)
            ?.children(
              d.backdrop(
                h.div
                  .attr("data-slot", "dialog-overlay")
                  .class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
              ),
              d.viewport(h.div.class(dialogViewport)).children(popup)
            )
        );
    },
  });
}

const isFull = ({ checked }: typeof Props.Type) =>
  checked !== null && checked.length >= MAX_FOLDERS_PER_CARD;
const fullError = (i18n: Translations) =>
  translateErrorKey(i18n.t("errors"), "folders.TOO_MANY_FOLDERS_ON_CARD");

/** Picks a folder, or checks a card's folders, and makes new ones. */
export const FolderChooser = Html.component({
  name: "FolderChooser",
  model: Model,
  props: Props,
  message: Message,
  events: Event,
  reads: { folders: Folders, i18n: I18n },
})
  .make({
    init: () => ({ active: 0, creating: false, error: null, query: "" }),
    update: {
      Answered: ($, { error, folder }) =>
        folder
          ? $.evolve({ creating: false, query: "" }).emit(Event.Chose(folder))
          : $.evolve({ creating: false, error }),
      ClickedClose: ($) => $.emit(Event.Close()),
      ClickedCreate: ($) => {
        const name = $.model.query.trim();
        if (
          $.model.creating ||
          newFolderOption(dataOf($.reads.folders), name) !== "create"
        ) {
          return $.model;
        }
        return isFull($.props)
          ? $.evolve({ error: fullError($.reads.i18n) })
          : $.evolve({ creating: true, error: null }).run(
              CreateFolder.make({ name })
            );
      },
      ClickedFolder: ($, { id }) => {
        const folder = dataOf($.reads.folders)?.find((item) => item.id === id);
        if (!folder) {
          return $.model;
        }
        return isFull($.props) && !$.props.checked?.includes(id)
          ? $.evolve({ error: fullError($.reads.i18n) })
          : $.evolve({ error: null }).emit(
              Event.Chose({ id, name: folder.name })
            );
      },
      Highlighted: ($, { index }) =>
        $.evolve({ active: index }).run(
          HtmlCommand.scrollIntoView(activeOption, () => Message.Moved(), {
            block: "nearest",
          })
        ),
      Moved: ($) => $.model,
      Typed: ($, { value }) =>
        $.evolve({ active: 0, error: null, query: value }),
    },
    view: (h, model) =>
      dialog(
        h,
        dataFrom(model, h.props, dataOf(h.reads.folders), h.reads.i18n)
      ),
  })
  .pipe(Component.provide(CreateFolder.layer));

import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import { step } from "effect/ui/kit/ListNavigation";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { Check, Plus, Search, X } from "vadivam";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_NAME_INPUT_MAX_LENGTH,
  type FolderSummary,
} from "@/lib/folders";
import { useScoped } from "@/lib/scoped";

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  count: Schema.Number,
  checked: Schema.Boolean,
});
const Props = Schema.Struct({
  listId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  close: Schema.String,
  query: Schema.String,
  search: Schema.String,
  placeholder: Schema.String,
  label: Schema.String,
  empty: Schema.String,
  create: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  folders: Schema.Array(Row),
  checklist: Schema.Boolean,
  active: Schema.Number,
});
const Action = UiSchema.TaggedEnum({
  Close: {},
  Query: { value: Schema.String },
  Activate: { index: Schema.Number },
  Choose: { id: Schema.String },
  Create: {},
});
type H = Html.H<typeof Action.Type>;
type Data = typeof Props.Type;

function optionId(listId: string, index: number) {
  return `${listId}-option-${index}`;
}

function keyAction(p: Data, { key, composing }: Html.KeyPayload) {
  if (composing) {
    return;
  }
  const count = p.folders.length + Number(p.create !== null);
  if (!p.checklist && count > 0 && (key === "ArrowDown" || key === "ArrowUp")) {
    return Action.Activate({
      index: step(p.active, count - 1, key === "ArrowDown" ? 1 : -1),
    });
  }
  if (key !== "Enter") {
    return;
  }
  const folder =
    p.checklist && p.folders.length !== 1 ? undefined : p.folders[p.active];
  if (folder) {
    return Action.Choose({ id: folder.id });
  }
  return p.create && !p.busy ? Action.Create() : undefined;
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
    .on("input", ({ value }) => Action.Query({ value }))
    .on("keydown", (event) => keyAction(p, event), { preventDefault: true });
  if (p.checklist) {
    return input;
  }
  const combo = input.attrs({
    "aria-autocomplete": "list",
    "aria-controls": p.listId,
    "aria-expanded": "true",
    role: "combobox",
  });
  return p.folders.length || p.create
    ? combo.attr("aria-activedescendant", optionId(p.listId, p.active))
    : combo;
}

function choice(h: H, p: Data, index: number, folder?: typeof Row.Type) {
  const active = index === p.active;
  const base = h.button
    .attr("type", "button")
    .class(
      "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none"
    )
    .disabled(!folder && p.busy)
    .on("click", folder ? Action.Choose({ id: folder.id }) : Action.Create());
  const button = p.checklist
    ? base.class("hover:bg-accent focus-visible:bg-accent")
    : base
        .attrs({
          id: optionId(p.listId, index),
          role: "option",
          "aria-selected": active ? "true" : "false",
          tabindex: "-1",
        })
        .class(active && "bg-accent text-accent-foreground")
        .on("pointerenter", ({ pointerType }) =>
          pointerType === "mouse" ? Action.Activate({ index }) : undefined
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
    .attrs({ id: p.listId, "aria-label": p.label })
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

const Picker = Html.component({
  name: "FolderChooser",
  model: Schema.Struct({}),
  props: Props,
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const p = h.props;
    return Dialog(h, {
      props: { open: true },
      onEmit: {
        RequestedClose: () => Action.Close(),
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
  },
});

interface FolderChooserProps {
  busy: boolean;
  canCreate: boolean;
  checked?: readonly string[];
  description: string;
  error: string | null;
  folders: readonly FolderSummary[];
  loading: boolean;
  onChoose: (folder: FolderSummary) => void;
  onClose: () => void;
  onCreate: () => void;
  onQuery: (query: string) => void;
  query: string;
  title: string;
}

export function FolderChooser({
  title,
  description,
  query,
  checked,
  busy,
  loading,
  canCreate,
  folders,
  error,
  onClose,
  onCreate,
  onQuery,
  onChoose,
}: FolderChooserProps) {
  const listId = useId();
  const t = useTranslations("folders.list");
  const ui = useTranslations("ui");
  const [index, setIndex] = useState(0);
  const active = index < folders.length + Number(canCreate) ? index : 0;
  useScoped(
    () =>
      Effect.sync(() => {
        if (!checked) {
          document
            .getElementById(optionId(listId, active))
            ?.scrollIntoView({ block: "nearest" });
        }
      }),
    [active, checked, listId]
  );
  const empty = query.trim() ? t("noMatch") : t("noFolders");
  return (
    <EffectView
      component={Picker}
      onEmit={(action) => {
        switch (action._tag) {
          case "Close":
            onClose();
            break;
          case "Query":
            setIndex(0);
            onQuery(action.value);
            break;
          case "Choose": {
            const folder = folders.find((f) => f.id === action.id);
            if (folder) {
              onChoose(folder);
            }
            break;
          }
          case "Activate":
            setIndex(action.index);
            break;
          case "Create":
            if (canCreate && !busy) {
              onCreate();
            }
            break;
          default:
            break;
        }
      }}
      props={{
        listId,
        title,
        description,
        query,
        busy,
        error,
        active,
        close: ui("close"),
        search: t("searchLabel"),
        placeholder: t("searchPlaceholder"),
        label: t("listLabel"),
        empty: loading ? t("loading") : empty,
        create: canCreate ? t("createNamed", { name: query.trim() }) : null,
        checklist: checked !== undefined,
        folders: folders.map((f) => ({
          id: f.id,
          name: f.name,
          color: f.color
            ? FOLDER_DOT_CLASSES[f.color]
            : "border-muted-foreground/50 border-[1.5px]",
          count: f.cardCount ?? 0,
          checked: checked?.includes(f.id) ?? false,
        })),
      }}
    />
  );
}

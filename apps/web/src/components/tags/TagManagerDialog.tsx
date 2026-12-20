import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { MAX_TAG_NAME_LENGTH, tagKey, typedTagName } from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useMemo, useState } from "react";
import { Check, Search, Tag } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { useRetainedWhileClosing } from "@/hooks/useRetainedWhileClosing";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import type { StartTagOperationInput } from "@/hooks/useTagOperations";
import { useScoped } from "@/lib/scoped";
import { appErrorData } from "@/lib/serverErrors";
import {
  explainTagNameInput,
  type TagSummaryItem,
  tagDisplayName,
} from "@/lib/tags";
import { fieldClass, tagDialog, tagInputClass } from "./tagDialog";

export type TagManagerMode = "rename" | "merge" | "delete";

const MERGE_LIST_LIMIT = 200;

interface TagManagerDialogProps {
  initialTarget?: string;
  mode: TagManagerMode | null;
  onModeChange: (mode: TagManagerMode, target?: string) => void;
  onOpenChange: (open: boolean) => void;
  onStart: (input: StartTagOperationInput) => Effect.Effect<unknown, unknown>;
  open: boolean;
  tag: TagSummaryItem | null;
  tags: readonly TagSummaryItem[];
}

export function TagManagerDialog({
  mode,
  open,
  tag,
  tags,
  initialTarget,
  onModeChange,
  onOpenChange,
  onStart,
}: TagManagerDialogProps) {
  const shown = useRetainedWhileClosing(
    tag && mode ? { initialTarget, mode, tag } : null,
    open
  );
  if (!shown) {
    return null;
  }
  return (
    <TagManagerForm
      initialTarget={shown.initialTarget}
      key={`${shown.mode}:${shown.tag.name}:${shown.initialTarget ?? ""}`}
      mode={shown.mode}
      onModeChange={onModeChange}
      onOpenChange={onOpenChange}
      onStart={onStart}
      open={open}
      tag={shown.tag}
      tags={tags}
    />
  );
}

function TagManagerForm({
  open,
  mode,
  tag,
  tags,
  initialTarget,
  onModeChange,
  onOpenChange,
  onStart,
}: Omit<TagManagerDialogProps, "mode" | "tag"> & {
  mode: TagManagerMode;
  tag: TagSummaryItem;
}) {
  const t = useTranslations("modals.tagManager");
  const ui = useTranslations("ui");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const tErrors = useTranslations("errors");
  const intlLocale = useIntlLocale();
  const inputId = useId();
  const listId = useId();
  const shownName = tagDisplayName(tag);
  const [name, setName] = useState(shownName);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null>(initialTarget ?? null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [serverError, setServerError] = useState<{
    code?: string;
    message: string;
  } | null>(null);

  const [startChange, isSaving] = useSingleFlight(
    (input: StartTagOperationInput) => {
      setServerError(null);
      return onStart(input).pipe(
        Effect.matchEffect({
          onFailure: (caught) =>
            Effect.sync(() =>
              setServerError({
                code: appErrorData(caught).code,
                message: errors.message(caught, t("startFailed")),
              })
            ),
          onSuccess: () => Effect.sync(() => onOpenChange(false)),
        })
      );
    }
  );

  const fromKey = tagKey(tag.name);
  const trimmed = name.trim();
  // A rename's new name loses its leading `#`s on the server, so compare that.
  const renamedKey = tagKey(typedTagName(trimmed));
  const existing =
    mode === "rename" && renamedKey && renamedKey !== fromKey
      ? tags.find((item) => item.name === renamedKey)
      : undefined;

  const mergeTargets = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tags.filter(
      (item) => item.name !== fromKey && (!needle || item.name.includes(needle))
    );
  }, [fromKey, query, tags]);
  const shownTargets = mergeTargets.slice(0, MERGE_LIST_LIMIT);
  useScoped(
    () =>
      Effect.sync(() => {
        if (mode === "merge") {
          document
            .getElementById(`${listId}-option-${activeIndex}`)
            ?.scrollIntoView?.({ block: "nearest" });
        }
      }),
    [activeIndex, listId, mode]
  );

  let problem: string | null = null;
  if (mode === "rename") {
    problem = trimmed ? explainTagNameInput(trimmed, tErrors) : null;
    if (!problem && existing) {
      problem = t("nameTaken", { name: tagDisplayName(existing) });
    }
  }
  const canSubmit =
    !(isSaving || problem) &&
    (mode === "delete" ||
      (mode === "rename" && Boolean(trimmed) && trimmed !== shownName) ||
      (mode === "merge" && target !== null));

  const mergeSuggestion =
    existing?.name ??
    (serverError?.code === "TAG_EXISTS" ? renamedKey : undefined);
  const errorText = problem ?? serverError?.message ?? null;

  const titles: Record<TagManagerMode, string> = {
    rename: t("renameTitle"),
    merge: t("mergeTitle", { name: shownName }),
    delete: t("deleteTitle", { name: shownName }),
  };
  const descriptions: Record<TagManagerMode, string> = {
    rename: t("renameDescription", { name: shownName, count: tag.count }),
    merge: t("mergeDescription", { name: shownName }),
    delete: t("deleteDescription", { name: shownName, count: tag.count }),
  };
  const targetItem = tags.find((item) => item.name === target);
  const mergeTo = targetItem ? tagDisplayName(targetItem) : (target ?? "");
  const submitLabels: Record<TagManagerMode, string> = {
    rename: tc("rename"),
    merge: target
      ? t("mergeInto", {
          name: targetItem ? tagDisplayName(targetItem) : target,
        })
      : t("merge"),
    delete: t("deleteTag"),
  };

  function onEmit(event: typeof Action.Type) {
    switch (event._tag) {
      case "Close":
        onOpenChange(false);
        return;
      case "Closed":
        setName(shownName);
        setQuery("");
        setTarget(initialTarget ?? null);
        setActiveIndex(0);
        setServerError(null);
        return;
      case "Submit":
        if (open && canSubmit) {
          startChange(
            mode === "delete"
              ? { kind: "delete", from: tag.name }
              : {
                  kind: mode,
                  from: tag.name,
                  to: mode === "merge" ? mergeTo : typedTagName(trimmed),
                }
          );
        }
        return;
      case "Suggest":
        if (mergeSuggestion) {
          onModeChange("merge", mergeSuggestion);
        }
        return;
      case "Name":
        setName(event.value);
        setServerError(null);
        return;
      case "SelectName": {
        const field = document.getElementById(inputId);
        if (field instanceof HTMLInputElement) {
          field.select();
        }
        return;
      }
      case "Query":
        setQuery(event.value);
        setActiveIndex(0);
        return;
      case "Active":
        setActiveIndex(event.index);
        return;
      case "Pick":
        setTarget(event.value);
        setActiveIndex(event.index);
        setServerError(null);
        return;
      default:
        return;
    }
  }
  return (
    <EffectView
      component={TagDialog}
      onEmit={onEmit}
      props={{
        open,
        mode,
        inputId,
        listId,
        canSubmit,
        name,
        query,
        target,
        activeIndex,
        title: titles[mode],
        description: descriptions[mode],
        submit: submitLabels[mode],
        cancel: tc("cancel"),
        close: ui("close"),
        newName: t("newName"),
        findTag: t("findTag"),
        tagsLabel: t("tagsLabel"),
        empty: query.trim() ? t("noMatch") : t("noOtherTags"),
        more:
          mergeTargets.length > MERGE_LIST_LIMIT ? t("typeToFindMore") : null,
        errorText,
        suggest:
          mergeSuggestion && mode === "rename"
            ? t("mergeIntoInstead", { name: mergeSuggestion })
            : null,
        items:
          mode === "merge"
            ? shownTargets.map((item) => ({
                name: item.name,
                label: tagDisplayName(item),
                count: item.count.toLocaleString(intlLocale),
              }))
            : [],
      }}
    />
  );
}

const nullable = Schema.NullOr(Schema.String);
const Props = Schema.Struct({
  open: Schema.Boolean,
  mode: Schema.Literals(["rename", "merge", "delete"]),
  inputId: Schema.String,
  listId: Schema.String,
  canSubmit: Schema.Boolean,
  name: Schema.String,
  query: Schema.String,
  target: nullable,
  activeIndex: Schema.Number,
  title: Schema.String,
  description: Schema.String,
  submit: Schema.String,
  cancel: Schema.String,
  close: Schema.String,
  newName: Schema.String,
  findTag: Schema.String,
  tagsLabel: Schema.String,
  empty: Schema.String,
  more: nullable,
  errorText: nullable,
  suggest: nullable,
  items: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      label: Schema.String,
      count: Schema.String,
    })
  ),
});
const Action = UiSchema.TaggedEnum({
  Close: {},
  Closed: {},
  Submit: {},
  Suggest: {},
  SelectName: {},
  Name: { value: Schema.String },
  Query: { value: Schema.String },
  Active: { index: Schema.Number },
  Pick: { value: Schema.String, index: Schema.Number },
});
type H = Html.H<typeof Action.Type>;
type Data = typeof Props.Type;
function renameField(h: H, p: Data) {
  return h.div.class("space-y-2").children(
    h.label
      .attrs({ for: p.inputId, "data-slot": "label" })
      .class("text-sm/none font-medium flex items-center gap-2 select-none")
      .children(p.newName),
    h.input
      .attrs({
        id: p.inputId,
        "data-slot": "input",
        "aria-describedby": p.errorText ? `${p.inputId}-error` : undefined,
        "aria-invalid": p.errorText ? "true" : undefined,
        autocomplete: "off",
        dir: "auto",
        maxlength: String(MAX_TAG_NAME_LENGTH * 2),
      })
      .class(fieldClass, tagInputClass)
      .value(p.name)
      .on("focus", Action.SelectName())
      .on("input", ({ value }) => Action.Name({ value }))
  );
}

function navigate(p: Data, { key, composing }: Html.KeyPayload) {
  const count = p.items.length;
  if (composing || !count) {
    return;
  }
  if (key === "ArrowDown") {
    return Action.Active({ index: (p.activeIndex + 1) % count });
  }
  if (key === "ArrowUp") {
    return Action.Active({ index: (p.activeIndex - 1 + count) % count });
  }
  const active = p.items[p.activeIndex];
  if (key === "Enter" && active && active.name !== p.target) {
    return Action.Pick({ value: active.name, index: p.activeIndex });
  }
}

function mergeSearch(h: H, p: Data) {
  return h.div.class("relative border-y").children(
    Icon(h, Search, {
      class:
        "text-muted-foreground pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2",
    }),
    h.input
      .attrs({
        role: "combobox",
        "data-slot": "input",
        "aria-activedescendant": p.items[p.activeIndex]
          ? `${p.listId}-option-${p.activeIndex}`
          : undefined,
        "aria-autocomplete": "list",
        "aria-controls": p.listId,
        "aria-expanded": "true",
        "aria-label": p.findTag,
        placeholder: p.findTag,
      })
      .class(
        fieldClass,
        "h-11 rounded-none border-0 pl-11 shadow-none focus-visible:ring-0"
      )
      .value(p.query)
      .on("input", ({ value }) => Action.Query({ value }))
      .on("keydown", (event) => navigate(p, event), { preventDefault: true })
  );
}

function mergeList(h: H, p: Data) {
  const options = p.items.map((item, index) => {
    const selected = item.name === p.target;
    const active = index === p.activeIndex;
    return h.button
      .key(item.name)
      .attrs({
        "aria-selected": selected ? "true" : "false",
        "data-active": active ? "" : undefined,
        id: `${p.listId}-option-${index}`,
        role: "option",
        tabindex: "-1",
        type: "button",
      })
      .class(
        "hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none",
        active && !selected && "bg-accent/60",
        selected && "bg-accent text-accent-foreground"
      )
      .on("click", Action.Pick({ value: item.name, index }))
      .on("pointerenter", Action.Active({ index }))
      .children(
        Icon(h, Tag, { class: "text-muted-foreground size-3.5 shrink-0" }),
        h.span
          .attrs({ dir: "auto", title: item.label })
          .class("min-w-0 flex-1 truncate")
          .children(item.label),
        selected
          ? Icon(h, Check, { class: "size-4" })
          : h.span
              .class("text-muted-foreground text-xs tabular-nums")
              .children(item.count)
      );
  });
  return h.div
    .attrs({ id: p.listId, role: "listbox", "aria-label": p.tagsLabel })
    .class("max-h-64 overflow-y-auto p-1.5")
    .children(
      options.length === 0 &&
        h.p
          .class("text-muted-foreground px-3 py-6 text-center text-sm")
          .children(p.empty),
      options,
      p.more &&
        h.p.class("text-muted-foreground px-3 py-2 text-xs").children(p.more)
    );
}

function form(h: H, p: Data) {
  const merge = p.mode === "merge";
  const error =
    p.errorText &&
    h.div
      .attrs({ role: "alert", id: `${p.inputId}-error` })
      .class("space-y-1.5 text-sm", merge && "border-t px-5 py-3")
      .children(
        h.p.class("text-destructive").children(p.errorText),
        p.suggest &&
          h.button
            .attr("type", "button")
            .class(buttonVariants({ variant: "link" }), "h-auto p-0")
            .on("click", Action.Suggest())
            .children(p.suggest)
      );
  const footer = h.div
    .key("footer")
    .attr("data-slot", "dialog-footer")
    .class(
      "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
      merge && "border-t p-4"
    )
    .children(
      h.button
        .attr("type", "button")
        .class(buttonVariants({ variant: "outline" }))
        .on("click", Action.Close())
        .children(p.cancel),
      h.button
        .attr("type", "submit")
        .class(
          buttonVariants({
            variant: p.mode === "delete" ? "destructive" : "default",
          }),
          "max-w-full"
        )
        .disabled(!p.canSubmit)
        .children(h.span.class("truncate").children(p.submit))
    );
  return h.form
    .class("min-w-0", !merge && "space-y-5")
    .on("submit", Action.Submit(), { preventDefault: true })
    .children(
      p.mode === "rename" && renameField(h, p),
      merge && mergeSearch(h, p),
      merge && mergeList(h, p),
      error,
      footer
    );
}
const TagDialog = Html.component({
  name: "TagManager",
  model: Schema.Struct({}),
  props: Props,
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) =>
    tagDialog(h, h.props, Action.Close(), () => form(h, h.props), {
      merge: h.props.mode === "merge",
      closedAction: Action.Closed(),
    }),
});

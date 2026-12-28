import {
  MAX_TAG_NAME_LENGTH,
  tagKey,
  typedTagName,
} from "@teak/shared/cards/tags";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, Search, Tag } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { appErrorData, serverErrorMessage } from "@/lib/serverErrors";
import { TagChange, TagItems, tagChanger } from "@/lib/tagOperations";
import {
  explainTagNameInput,
  type TagSummaryItem,
  tagDisplayName,
} from "@/lib/tags";
import { fieldClass, tagDialog, tagInputClass } from "./tagDialog";

const MERGE_LIST_LIMIT = 200;
// One dialog is on the page at a time.
const INPUT_ID = "tag-manager-name";
const LIST_ID = "tag-manager-list";

const Message = UiSchema.TaggedEnum({
  ClickedClose: {},
  ClickedMerge: {},
  Closed: {},
  Failed: { code: Schema.optional(Schema.String), message: Schema.String },
  FocusedName: {},
  Highlighted: { index: Schema.Number },
  Moved: {},
  Picked: { index: Schema.Number, value: Schema.String },
  Started: {},
  Submitted: {},
  TypedName: { value: Schema.String },
  TypedQuery: { value: Schema.String },
});
const Event = UiSchema.TaggedEnum({
  Close: {},
  /** Asks to merge into the tag that already has the typed name. */
  MergeInto: { target: Schema.String },
});

class StartChange extends Command.Service<StartChange>()("tags/StartChange", {
  args: TagChange.fields,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const change = yield* tagChanger;
      return (input) =>
        change(input).pipe(
          Effect.match({
            onFailure: (error) =>
              Message.Failed({
                code: appErrorData(error).code,
                message: serverErrorMessage(
                  words().t("errors"),
                  error,
                  words().t("modals.tagManager")("startFailed")
                ),
              }),
            onSuccess: () => Message.Started(),
          })
        );
    })
  );
}

const nameInput = Html.ref("NewTagName", "input");
const activeOption = Html.ref("ActiveTag", "button");

export const TagManagerMode = Schema.Literals(["rename", "merge", "delete"]);
const Props = Schema.Struct({
  mode: TagManagerMode,
  open: Schema.Boolean,
  tag: Schema.Struct({
    count: Schema.Number,
    label: Schema.optional(Schema.String),
    name: Schema.String,
  }),
  /** The tag to merge into, picked already. */
  target: Schema.NullOr(Schema.String),
});
const Model = Schema.Struct({
  active: Schema.Number,
  failure: Schema.NullOr(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.String,
    })
  ),
  name: Schema.String,
  query: Schema.String,
  saving: Schema.Boolean,
  target: Schema.NullOr(Schema.String),
});

const initial = ({ tag, target }: typeof Props.Type): typeof Model.Type => ({
  active: 0,
  failure: null,
  name: tagDisplayName(tag),
  query: "",
  saving: false,
  target,
});

/** What the dialog makes of what was typed and picked so far. */
const read = (
  model: typeof Model.Type,
  { mode, tag }: typeof Props.Type,
  tags: readonly TagSummaryItem[],
  i18n: Translations
) => {
  const t = i18n.t("modals.tagManager");
  const from = tagKey(tag.name);
  const name = model.name.trim();
  // A new name loses its leading `#`s on the server, so compare that.
  const renamed = tagKey(typedTagName(name));
  const existing =
    mode === "rename" && renamed && renamed !== from
      ? tags.find((item) => item.name === renamed)
      : undefined;
  let problem: string | null = null;
  if (mode === "rename") {
    problem = name ? explainTagNameInput(name, i18n.t("errors")) : null;
    if (!problem && existing) {
      problem = t("nameTaken", { name: tagDisplayName(existing) });
    }
  }
  const picked = tags.find((item) => item.name === model.target);
  const target = picked ? tagDisplayName(picked) : model.target;
  const ready = {
    delete: true,
    merge: target !== null,
    rename: Boolean(name) && name !== tagDisplayName(tag),
  }[mode];
  const change: typeof TagChange.Type = {
    from: tag.name,
    kind: mode,
    ...(mode === "rename" && { to: typedTagName(name) }),
    ...(mode === "merge" && { to: target ?? "" }),
  };
  return {
    change: ready && !problem && !model.saving ? change : null,
    mergeInto:
      existing?.name ??
      (model.failure?.code === "TAG_EXISTS" ? renamed : undefined),
    problem,
    target,
  };
};

const mergeTargets = (
  { query }: typeof Model.Type,
  { tag }: typeof Props.Type,
  tags: readonly TagSummaryItem[]
) => {
  const from = tagKey(tag.name);
  const needle = query.trim().toLowerCase();
  return tags.filter(
    ({ name }) => name !== from && (!needle || name.includes(needle))
  );
};

const dataFrom = (
  model: typeof Model.Type,
  props: typeof Props.Type,
  tags: readonly TagSummaryItem[],
  i18n: Translations
) => {
  const t = i18n.t("modals.tagManager");
  const { mode, tag } = props;
  const name = tagDisplayName(tag);
  const { change, mergeInto, problem, target } = read(model, props, tags, i18n);
  const targets = mode === "merge" ? mergeTargets(model, props, tags) : [];
  return {
    active: model.active,
    canSubmit: change !== null,
    cancel: i18n.t("common")("cancel"),
    close: i18n.t("ui")("close"),
    description: {
      rename: t("renameDescription", { name, count: tag.count }),
      merge: t("mergeDescription", { name }),
      delete: t("deleteDescription", { name, count: tag.count }),
    }[mode],
    empty: model.query.trim() ? t("noMatch") : t("noOtherTags"),
    errorText: problem ?? model.failure?.message ?? null,
    findTag: t("findTag"),
    items: targets.slice(0, MERGE_LIST_LIMIT).map((item) => ({
      count: item.count.toLocaleString(i18n.intl),
      label: tagDisplayName(item),
      name: item.name,
    })),
    mode,
    more: targets.length > MERGE_LIST_LIMIT ? t("typeToFindMore") : null,
    name: model.name,
    newName: t("newName"),
    open: props.open,
    query: model.query,
    submit: {
      rename: i18n.t("common")("rename"),
      merge: target ? t("mergeInto", { name: target }) : t("merge"),
      delete: t("deleteTag"),
    }[mode],
    suggest:
      mergeInto && mode === "rename"
        ? t("mergeIntoInstead", { name: mergeInto })
        : null,
    tagsLabel: t("tagsLabel"),
    target: model.target,
    title: {
      rename: t("renameTitle"),
      merge: t("mergeTitle", { name }),
      delete: t("deleteTitle", { name }),
    }[mode],
  };
};
type Data = ReturnType<typeof dataFrom>;
type H = Html.H<typeof Message.Type>;

function renameField(h: H, p: Data) {
  return h.div.class("space-y-2").children(
    h.label
      .attrs({ for: INPUT_ID, "data-slot": "label" })
      .class("text-sm/none font-medium flex items-center gap-2 select-none")
      .children(p.newName),
    h.input
      .attrs({
        id: INPUT_ID,
        "data-slot": "input",
        "aria-describedby": p.errorText ? `${INPUT_ID}-error` : undefined,
        "aria-invalid": p.errorText ? "true" : undefined,
        autocomplete: "off",
        dir: "auto",
        maxlength: String(MAX_TAG_NAME_LENGTH * 2),
      })
      .class(fieldClass, tagInputClass)
      .ref(nameInput)
      .value(p.name)
      .on("focus", Message.FocusedName())
      .on("input", ({ value }) => Message.TypedName({ value }))
  );
}

function navigate(p: Data, { key, composing }: Html.KeyPayload) {
  const count = p.items.length;
  if (composing || !count) {
    return;
  }
  if (key === "ArrowDown") {
    return Message.Highlighted({ index: (p.active + 1) % count });
  }
  if (key === "ArrowUp") {
    return Message.Highlighted({ index: (p.active - 1 + count) % count });
  }
  const active = p.items[p.active];
  if (key === "Enter" && active && active.name !== p.target) {
    return Message.Picked({ value: active.name, index: p.active });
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
        "aria-activedescendant": p.items[p.active]
          ? `${LIST_ID}-option-${p.active}`
          : undefined,
        "aria-autocomplete": "list",
        "aria-controls": LIST_ID,
        "aria-expanded": "true",
        "aria-label": p.findTag,
        placeholder: p.findTag,
      })
      .class(
        fieldClass,
        "h-11 rounded-none border-0 pl-11 shadow-none focus-visible:ring-0"
      )
      .value(p.query)
      .on("input", ({ value }) => Message.TypedQuery({ value }))
      .on("keydown", (event) => navigate(p, event), { preventDefault: true })
  );
}

function mergeList(h: H, p: Data) {
  const options = p.items.map((item, index) => {
    const selected = item.name === p.target;
    const active = index === p.active;
    const option = h.button.key(item.name);
    return (active ? option.ref(activeOption) : option)
      .attrs({
        "aria-selected": selected ? "true" : "false",
        "data-active": active ? "" : undefined,
        id: `${LIST_ID}-option-${index}`,
        role: "option",
        tabindex: "-1",
        type: "button",
      })
      .class(
        "hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none",
        active && !selected && "bg-accent/60",
        selected && "bg-accent text-accent-foreground"
      )
      .on("click", Message.Picked({ value: item.name, index }))
      .on("pointerenter", Message.Highlighted({ index }))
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
    .attrs({ id: LIST_ID, role: "listbox", "aria-label": p.tagsLabel })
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
      .attrs({ role: "alert", id: `${INPUT_ID}-error` })
      .class("space-y-1.5 text-sm", merge && "border-t px-5 py-3")
      .children(
        h.p.class("text-destructive").children(p.errorText),
        p.suggest &&
          h.button
            .attr("type", "button")
            .class(buttonVariants({ variant: "link" }), "h-auto p-0")
            .on("click", Message.ClickedMerge())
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
        .on("click", Message.ClickedClose())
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
    .on("submit", Message.Submitted(), { preventDefault: true })
    .children(
      p.mode === "rename" && renameField(h, p),
      merge && mergeSearch(h, p),
      merge && mergeList(h, p),
      error,
      footer
    );
}

/**
 * Renames, merges or deletes a tag. Give it a `key` of the tag and the mode,
 * so what was typed for one never shows for another.
 */
export const TagManager = Html.component({
  name: "TagManager",
  model: Model,
  props: Props,
  message: Message,
  events: Event,
  reads: { i18n: I18n, tags: TagItems },
})
  .make({
    init: ($) => initial($.props),
    update: {
      ClickedClose: ($) => $.emit(Event.Close()),
      ClickedMerge: ($) => {
        const { i18n, tags } = $.reads;
        const { mergeInto } = read($.model, $.props, tags ?? [], i18n);
        return mergeInto
          ? $.emit(Event.MergeInto({ target: mergeInto }))
          : $.model;
      },
      Closed: ($) => initial($.props),
      Failed: ($, { code, message }) =>
        $.evolve({ failure: { code, message }, saving: false }),
      FocusedName: ($) =>
        $.run(HtmlCommand.select(nameInput, () => Message.Moved())),
      Highlighted: ($, { index }) =>
        $.evolve({ active: index }).run(
          HtmlCommand.scrollIntoView(activeOption, () => Message.Moved(), {
            block: "nearest",
          })
        ),
      Moved: ($) => $.model,
      Picked: ($, { index, value }) =>
        $.evolve({ active: index, failure: null, target: value }),
      Started: ($) => $.evolve({ saving: false }).emit(Event.Close()),
      Submitted: ($) => {
        const { i18n, tags } = $.reads;
        const { change } = read($.model, $.props, tags ?? [], i18n);
        return change && $.props.open
          ? $.evolve({ failure: null, saving: true }).run(
              StartChange.make(change)
            )
          : $.model;
      },
      TypedName: ($, { value }) => $.evolve({ failure: null, name: value }),
      TypedQuery: ($, { value }) => $.evolve({ active: 0, query: value }),
    },
    view: (h, model) => {
      const data = dataFrom(model, h.props, h.reads.tags ?? [], h.reads.i18n);
      return tagDialog(h, data, Message.ClickedClose(), () => form(h, data), {
        merge: data.mode === "merge",
        closedAction: Message.Closed(),
      });
    },
  })
  .pipe(Component.provide(StartChange.layer));

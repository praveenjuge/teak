import { MAX_SMART_FOLDER_QUERY_LENGTH } from "@teak/shared/cards/folders";
import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Checkbox } from "effect/ui/kit/Checkbox";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, Plus, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";

// One dialog is on the page at a time.
const TAGS_ID = "folder-rule-tags";
const QUERY_ID = "folder-rule-query";
const ENABLED_ID = "folder-rule-enabled";

const optionalText = Schema.NullOr(Schema.String);
export const RulesProps = Schema.Struct({
  expanded: Schema.Boolean,
  focusTags: Schema.Boolean,
  tags: Schema.Array(
    Schema.Struct({ tag: Schema.String, remove: Schema.String })
  ),
  tagInput: Schema.String,
  atTagLimit: Schema.Boolean,
  tagHelp: optionalText,
  tagInvalid: Schema.Boolean,
  hiddenWarning: optionalText,
  query: Schema.String,
  queryHelp: optionalText,
  queryInvalid: Schema.Boolean,
  showEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
  lastRunText: optionalText,
  canUndo: Schema.Boolean,
  isUndoing: Schema.Boolean,
  undoError: optionalText,
  addRule: Schema.String,
  legend: Schema.String,
  tagsLabel: Schema.String,
  tagsPlaceholder: Schema.String,
  fileLabel: Schema.String,
  enabledLabel: Schema.String,
  undoLastRun: Schema.String,
});
export const RuleAction = UiSchema.TaggedEnum({
  Expand: {},
  Undo: {},
  TagInput: { value: Schema.String },
  AddTag: {},
  RemoveTag: { tag: Schema.String },
  FileQuery: { value: Schema.String },
  Enabled: { checked: Schema.Boolean },
});
type H = Html.H<typeof RuleAction.Type>;
type P = typeof RulesProps.Type;
const focusTags = Mount.make("FocusFolderTags", {}, (node: HTMLInputElement) =>
  Effect.sync(() => {
    node.focus();
    return Component.noop;
  })
);
export const fieldLabel =
  "flex items-center gap-2 text-sm/none font-medium select-none";
export const fieldInput =
  "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 flex h-9 w-full min-w-0 rounded-full border bg-transparent px-3 py-1 transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 md:text-sm";

function tags(h: H, p: P) {
  const input = h.input
    .attrs({
      id: TAGS_ID,
      autocomplete: "off",
      placeholder: p.tags.length ? "" : p.tagsPlaceholder,
      "aria-describedby": p.tagHelp ? `${TAGS_ID}-help` : undefined,
      "aria-invalid": p.tagInvalid ? "true" : undefined,
    })
    .key("tag-input")
    .class(
      "placeholder:text-muted-foreground h-6 min-w-24 flex-1 bg-transparent px-1 text-sm outline-none disabled:cursor-not-allowed"
    )
    .disabled(p.atTagLimit)
    .value(p.tagInput)
    .on("input", ({ value }) => RuleAction.TagInput({ value }))
    .on(
      "keydown",
      ({ key, composing }) => {
        if (composing) {
          return;
        }
        if ((key === "Enter" || key === ",") && p.tagInput.trim()) {
          return RuleAction.AddTag();
        }
        const last = p.tags.at(-1);
        if (key === "Backspace" && !p.tagInput && last) {
          return RuleAction.RemoveTag({ tag: last.tag });
        }
      },
      { preventDefault: true }
    );
  return h.div.class("space-y-2").children(
    h.label.attr("for", TAGS_ID).class(fieldLabel).children(p.tagsLabel),
    h.div
      .class(
        "focus-within:border-ring focus-within:ring-ring/50 flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-transparent px-1.5 py-1 shadow-xs focus-within:ring-[3px]",
        p.tagInvalid ? "border-destructive" : "border-input"
      )
      .children(
        p.tags.map(({ tag, remove }) =>
          h.span
            .key(`tag:${tag}`)
            .class(
              "bg-secondary text-secondary-foreground inline-flex h-6 max-w-full items-center gap-0.5 rounded pr-0.5 pl-1.5 text-sm"
            )
            .children(
              h.span.attr("dir", "auto").class("truncate").children(tag),
              h.button
                .attrs({ type: "button", "aria-label": remove })
                .class(
                  "hover:bg-foreground/10 focus-visible:ring-ring flex size-5 items-center justify-center rounded-sm outline-none focus-visible:ring-2"
                )
                .on("click", RuleAction.RemoveTag({ tag }))
                .children(Icon(h, X, { class: "size-3" }))
            )
        ),
        p.focusTags ? input.onMount(focusTags()) : input
      ),
    p.tagHelp &&
      h.p
        .attrs({
          id: `${TAGS_ID}-help`,
          role: p.tagInvalid ? "alert" : undefined,
        })
        .class(
          "text-sm",
          p.tagInvalid ? "text-destructive" : "text-muted-foreground"
        )
        .children(p.tagHelp),
    p.hiddenWarning &&
      h.p
        .class("text-sm text-amber-700 dark:text-amber-400")
        .children(p.hiddenWarning)
  );
}

function fileQuery(h: H, p: P) {
  return h.div.class("space-y-2").children(
    h.label.attr("for", QUERY_ID).class(fieldLabel).children(p.fileLabel),
    h.input
      .attrs({
        id: QUERY_ID,
        "aria-describedby": p.queryHelp ? `${QUERY_ID}-help` : undefined,
        "aria-invalid": p.queryInvalid ? "true" : undefined,
        autocapitalize: "off",
        autocomplete: "off",
        autocorrect: "off",
        spellcheck: "false",
        maxlength: String(MAX_SMART_FOLDER_QUERY_LENGTH * 2),
        placeholder: "tag:fonts type:link",
      })
      .class(fieldInput, "font-mono text-[13px]")
      .value(p.query)
      .on("input", ({ value }) => RuleAction.FileQuery({ value })),
    h.p
      .attrs({
        "aria-live": "polite",
        id: `${QUERY_ID}-help`,
        role: p.queryInvalid ? "alert" : undefined,
      })
      .class(
        "text-sm empty:hidden",
        p.queryInvalid ? "text-destructive" : "text-muted-foreground"
      )
      .children(p.queryHelp),
    p.showEnabled &&
      Checkbox(h, {
        props: { checked: p.enabled },
        onEmit: { Toggled: ({ checked }) => RuleAction.Enabled({ checked }) },
        view: (c) =>
          h.div
            .class("flex items-center gap-2")
            .children(
              c
                .root(
                  h.button
                    .attr("id", ENABLED_ID)
                    .class(
                      "peer border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground dark:bg-input/30 dark:data-checked:bg-primary flex size-4 shrink-0 items-center justify-center rounded-[4px] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px]"
                    )
                )
                .children(
                  c
                    .indicator(
                      h.span.class(
                        "flex items-center justify-center text-current"
                      )
                    )
                    .children(Icon(h, Check, { class: "size-3.5" }))
                ),
              h.label
                .attr("for", ENABLED_ID)
                .class(fieldLabel)
                .children(p.enabledLabel)
            ),
      })
  );
}

export const FolderRulesFields = Html.component({
  name: "FolderRulesFields",
  props: RulesProps,
  model: Schema.Struct({}),
  message: RuleAction,
  events: RuleAction,
}).make({
  init: () => ({}),
  update: ($, action) => $.emit(action),
  view: (h) => {
    const p = h.props;
    const link = h.button
      .attr("type", "button")
      .class(
        buttonVariants({ size: "sm", variant: "link" }),
        "text-muted-foreground hover:text-foreground h-auto px-0"
      );
    if (!p.expanded) {
      return h.div.class("border-t pt-4").children(
        link
          .class("gap-1.5")
          .on("click", RuleAction.Expand())
          .children(Icon(h, Plus, { class: "size-3.5" }), p.addRule)
      );
    }
    return h.fieldset
      .class("space-y-4 border-t pt-5")
      .children(
        h.legend.class("sr-only").children(p.legend),
        tags(h, p),
        fileQuery(h, p),
        p.lastRunText &&
          h.div
            .class(
              "text-muted-foreground flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm"
            )
            .children(
              h.span.children(p.lastRunText),
              p.canUndo &&
                link
                  .disabled(p.isUndoing)
                  .on("click", RuleAction.Undo())
                  .children(p.undoLastRun)
            ),
        p.undoError &&
          h.p
            .attr("role", "alert")
            .class("text-destructive text-sm")
            .children(p.undoError)
      );
  },
});

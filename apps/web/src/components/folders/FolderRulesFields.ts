import "./folder-dialogs.css";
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
export const fieldLabel = "field-label";
export const fieldInput = "rule-input";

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
    .class("rule-tag-input")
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
  return h.div.class("stack").children(
    h.label.attr("for", TAGS_ID).class(fieldLabel).children(p.tagsLabel),
    h.div
      .class(
        "rule-tags",
        p.tagInvalid ? "rule-tags-invalid" : "folder-choice-unchecked"
      )
      .children(
        p.tags.map(({ tag, remove }) =>
          h.span
            .key(`tag:${tag}`)
            .class("rule-tag")
            .children(
              h.span.attr("dir", "auto").class("one-line").children(tag),
              h.button
                .attrs({ type: "button", "aria-label": remove })
                .class("rule-tag-remove")
                .on("click", RuleAction.RemoveTag({ tag }))
                .children(Icon(h, X, { class: "icon-xs" }))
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
        .class("small", p.tagInvalid ? "danger" : "muted")
        .children(p.tagHelp),
    p.hiddenWarning && h.p.class("rule-tag-warning").children(p.hiddenWarning)
  );
}

function fileQuery(h: H, p: P) {
  return h.div.class("stack").children(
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
      .class(fieldInput, "mono")
      .value(p.query)
      .on("input", ({ value }) => RuleAction.FileQuery({ value })),
    h.p
      .attrs({
        "aria-live": "polite",
        id: `${QUERY_ID}-help`,
        role: p.queryInvalid ? "alert" : undefined,
      })
      .class("rule-query", p.queryInvalid ? "danger" : "muted")
      .children(p.queryHelp),
    p.showEnabled &&
      Checkbox(h, {
        props: { checked: p.enabled },
        onEmit: { Toggled: ({ checked }) => RuleAction.Enabled({ checked }) },
        view: (c) =>
          h.div
            .class("row")
            .children(
              c
                .root(h.button.attr("id", ENABLED_ID).class("rule-checkbox"))
                .children(
                  c
                    .indicator(h.span.class("rule-checkbox-mark"))
                    .children(Icon(h, Check, { class: "icon-sm" }))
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
      .class(buttonVariants({ size: "sm", variant: "link" }), "rule-link");
    if (!p.expanded) {
      return h.div.class("rule-section").children(
        link
          .class("rule-link-row")
          .on("click", RuleAction.Expand())
          .children(Icon(h, Plus, { class: "icon-sm" }), p.addRule)
      );
    }
    return h.fieldset
      .class("rule-fieldset")
      .children(
        h.legend.class("visually-hidden").children(p.legend),
        tags(h, p),
        fileQuery(h, p),
        p.lastRunText &&
          h.div
            .class("rule-matches")
            .children(
              h.span.children(p.lastRunText),
              p.canUndo &&
                link
                  .disabled(p.isUndoing)
                  .on("click", RuleAction.Undo())
                  .children(p.undoLastRun)
            ),
        p.undoError &&
          h.p.attr("role", "alert").class("error-text").children(p.undoError)
      );
  },
});

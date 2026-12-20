import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { parseSearchQuery } from "@teak/shared";
import {
  MAX_FOLDER_AUTO_TAGS,
  MAX_SMART_FOLDER_QUERY_LENGTH,
} from "@teak/shared/folders";
import {
  explainInvalidTagName,
  HIDDEN_TAG_KEYS,
  tagKey,
  typedTagName,
} from "@teak/shared/tags";
import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Checkbox } from "effect/ui/kit/Checkbox";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { Check, Plus, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useUndoFolderRuleRun } from "@/hooks/useFolderMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { skipToken, useQuery } from "@/lib/appStore";
import type { FolderSummary } from "@/lib/folders";

import { folderQueries } from "@/lib/queries/folders";
import { useScoped } from "@/lib/scoped";
import { appErrorData } from "@/lib/serverErrors";

const PREVIEW_DELAY_MS = 300;

const hiddenTagIn = (tags: readonly string[]) =>
  tags.find((tag) =>
    (HIDDEN_TAG_KEYS as readonly string[]).includes(tagKey(tag))
  );

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const withTag = (tags: string[], tag: string) =>
  tags.some((other) => tagKey(other) === tagKey(tag)) ? tags : [...tags, tag];

export interface FolderRulesPatch {
  autoFileEnabled?: boolean;
  autoFileQuery: string | null;
  autoTags: string[];
}

/**
 * A manual folder's rules as the Edit folder dialog edits them: the tags
 * every card put in the folder gets, and a search whose matches are filed in
 * it. A tag still being typed counts, so Save doesn't drop it.
 */
export function useFolderRulesForm(
  folder: FolderSummary | null | undefined,
  open: boolean
) {
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [query, setQuery] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const canonicalQuery = parseSearchQuery(query).canonical;
  const [previewQuery, setPreviewQuery] = useDebouncedValue(
    canonicalQuery,
    PREVIEW_DELAY_MS
  );
  const active = open && folder?.kind === "manual";

  useScoped(
    () =>
      Effect.sync(() => {
        if (active) {
          setTags(folder.rules?.autoTags ?? []);
          setTagInput("");
          setQuery(folder.rules?.autoFile?.query ?? "");
          setPreviewQuery(folder.rules?.autoFile?.query ?? "");
          setEnabled(folder.rules?.autoFile?.enabled ?? true);
          setExpanded(
            (folder.rules?.autoTags.length ?? 0) > 0 ||
              Boolean(folder.rules?.autoFile)
          );
        }
      }),
    [active, folder, setPreviewQuery]
  );

  const preview = useQuery(
    folderQueries.rulePreview(
      active && previewQuery ? { query: previewQuery } : skipToken
    )
  ).data;
  const lastRun = useQuery(
    folderQueries.ruleRun(
      active && folder.ruleRunId
        ? { folderId: folder.id, runId: folder.ruleRunId }
        : skipToken
    )
  ).data;

  // A new auto-tag loses its leading `#`s, as the server saves it.
  const pendingTag = typedTagName(tagInput);
  // Typed text that cleans to nothing ("#") says "Name the tag" and blocks Save.
  const tagProblem = tagInput.trim() ? explainInvalidTagName(pendingTag) : null;
  const atTagLimit = tags.length >= MAX_FOLDER_AUTO_TAGS;
  const nextTags =
    pendingTag && !tagProblem && !atTagLimit ? withTag(tags, pendingTag) : tags;
  const queryProblem =
    preview && "error" in preview && previewQuery === canonicalQuery
      ? preview.error
      : null;
  const saved = folder?.rules;
  const savedEnabled = saved?.autoFile?.enabled ?? true;
  const unchanged =
    !active ||
    (sameList(nextTags, saved?.autoTags ?? []) &&
      canonicalQuery === (saved?.autoFile?.query ?? "") &&
      (!canonicalQuery || enabled === savedEnabled));

  return {
    active,
    addTag: () => {
      if (!pendingTag || tagProblem || atTagLimit) {
        return;
      }
      setTags(withTag(tags, pendingTag));
      setTagInput("");
    },
    atTagLimit,
    canonicalQuery,
    enabled,
    expanded,
    expand: () => setExpanded(true),
    folder,
    lastRun,
    patch: (): FolderRulesPatch | null =>
      unchanged
        ? null
        : {
            autoTags: nextTags,
            autoFileQuery: canonicalQuery || null,
            ...(canonicalQuery ? { autoFileEnabled: enabled } : {}),
          },
    nextTags,
    preview: previewQuery === canonicalQuery ? preview : undefined,
    problem: tagProblem ?? queryProblem,
    query,
    queryProblem,
    removeTag: (tag: string) => setTags(tags.filter((other) => other !== tag)),
    savedEnabled,
    setEnabled,
    setQuery,
    setTagInput,
    tagInput,
    tagProblem,
    tags,
    unchanged,
  };
}

export type FolderRulesForm = ReturnType<typeof useFolderRulesForm>;

export function useFolderRulesFields({
  form,
  onChange,
  onUndone,
}: {
  form: FolderRulesForm;
  onChange: () => void;
  onUndone: (runId: NonNullable<FolderRulesForm["lastRun"]>["id"]) => void;
}) {
  const t = useTranslations("folders.rules");
  const errors = useServerErrors();
  const tagInputId = useId();
  const queryId = useId();
  const enabledId = useId();
  const undoRun = useUndoFolderRuleRun();
  const [undoError, setUndoError] = useState<string | null>(null);
  const [focusTags, setFocusTags] = useState(false);
  useScoped(
    () =>
      Effect.sync(() => {
        if (!form.active) {
          setFocusTags(false);
          setUndoError(null);
        }
      }),
    [form.active]
  );
  const { folder, lastRun, preview } = form;

  const [undo, isUndoing] = useSingleFlight(() => {
    if (!(folder && lastRun)) {
      return Effect.void;
    }
    setUndoError(null);
    return undoRun({ folderId: folder.id, runId: lastRun.id }).pipe(
      Effect.matchEffect({
        onFailure: (caught) =>
          Effect.sync(() =>
            setUndoError(appErrorData(caught).message ?? t("undoFailed"))
          ),
        onSuccess: () => Effect.sync(() => onUndone(lastRun.id)),
      })
    );
  });

  let queryHelp: string | null = null;
  if (form.queryProblem) {
    queryHelp = errors.byEnglishMessage(form.queryProblem);
  } else if (form.canonicalQuery) {
    if (!preview || "error" in preview) {
      queryHelp = t("checking");
    } else {
      queryHelp = preview.capped
        ? t("matchesCapped", { count: preview.matches })
        : t("matches", { count: preview.matches });
    }
  }
  let tagHelp: string | null = null;
  if (form.tagProblem) {
    tagHelp = errors.byEnglishMessage(form.tagProblem);
  } else if (form.atTagLimit) {
    tagHelp = t("tagsLimit", { max: MAX_FOLDER_AUTO_TAGS });
  }
  const hiddenTag = hiddenTagIn(form.nextTags);
  const lastRunText = lastRun ? lastRunSummary(t, lastRun) : null;

  const props: typeof RulesProps.Type = {
    expanded: form.expanded,
    focusTags,
    tagInputId,
    queryId,
    enabledId,
    tags: form.tags.map((tag) => ({ tag, remove: t("removeTag", { tag }) })),
    tagInput: form.tagInput,
    atTagLimit: form.atTagLimit,
    tagHelp,
    tagInvalid: Boolean(form.tagProblem),
    hiddenWarning: hiddenTag ? t("hiddenWarning", { tag: hiddenTag }) : null,
    query: form.query,
    queryHelp,
    queryInvalid: Boolean(form.queryProblem),
    showEnabled: Boolean(form.canonicalQuery && !form.savedEnabled),
    enabled: form.enabled,
    lastRunText,
    canUndo: Boolean(lastRun?.canUndo),
    isUndoing,
    undoError: undoError ? errors.byEnglishMessage(undoError) : null,
    addRule: t("addRule"),
    legend: t("legend"),
    tagsLabel: t("tagsLabel"),
    tagsPlaceholder: t("tagsPlaceholder"),
    fileLabel: t("fileLabel"),
    enabledLabel: t("enabledLabel"),
    undoLastRun: t("undoLastRun"),
  };
  function onEmit(action: typeof RuleAction.Type) {
    switch (action._tag) {
      case "Expand":
        setFocusTags(true);
        form.expand();
        return;
      case "Undo":
        undo();
        return;
      case "TagInput":
        form.setTagInput(action.value);
        break;
      case "AddTag":
        form.addTag();
        break;
      case "RemoveTag":
        form.removeTag(action.tag);
        break;
      case "FileQuery":
        form.setQuery(action.value);
        break;
      case "Enabled":
        form.setEnabled(action.checked);
        break;
      default:
        return;
    }
    onChange();
  }
  return { props, onEmit };
}

type RulesTranslator = TeakTranslator<"folders.rules">;

const lastRunSummary = (
  t: RulesTranslator,
  run: NonNullable<FolderRulesForm["lastRun"]>
): string | null => {
  if (run.status === "running") {
    return t("lastRunRunning");
  }
  if (run.status === "undone") {
    return t("lastRunUndone");
  }
  return run.canUndo && run.changedCount > 0
    ? t("lastRun", { count: run.changedCount })
    : null;
};

const optionalText = Schema.NullOr(Schema.String);
export const RulesProps = Schema.Struct({
  expanded: Schema.Boolean,
  focusTags: Schema.Boolean,
  tagInputId: Schema.String,
  queryId: Schema.String,
  enabledId: Schema.String,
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
      id: p.tagInputId,
      autocomplete: "off",
      placeholder: p.tags.length ? "" : p.tagsPlaceholder,
      "aria-describedby": p.tagHelp ? `${p.tagInputId}-help` : undefined,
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
    h.label.attr("for", p.tagInputId).class(fieldLabel).children(p.tagsLabel),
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
          id: `${p.tagInputId}-help`,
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
    h.label.attr("for", p.queryId).class(fieldLabel).children(p.fileLabel),
    h.input
      .attrs({
        id: p.queryId,
        "aria-describedby": p.queryHelp ? `${p.queryId}-help` : undefined,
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
        id: `${p.queryId}-help`,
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
                    .attr("id", p.enabledId)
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
                .attr("for", p.enabledId)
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

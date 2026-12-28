import type { V1Result } from "@teak/api/operations";
import { parseSearchQuery } from "@teak/shared";
import { MAX_FOLDER_AUTO_TAGS } from "@teak/shared/cards/folders";
import {
  explainInvalidTagName,
  HIDDEN_TAG_KEYS,
  tagKey,
  typedTagName,
} from "@teak/shared/cards/tags";
import { Schema } from "effect";
import type { Translations } from "@/lib/i18n";
import { translateServerMessage } from "@/lib/serverErrors";
import type { RulesProps } from "./FolderRulesFields";

export const FolderRules = Schema.Struct({
  autoFile: Schema.NullOr(
    Schema.Struct({ enabled: Schema.Boolean, query: Schema.String })
  ),
  autoTags: Schema.Array(Schema.String),
});

/** What changes in a folder's rules when it is saved. */
export const RulesPatch = Schema.Struct({
  autoFileEnabled: Schema.optional(Schema.Boolean),
  autoFileQuery: Schema.NullOr(Schema.String),
  autoTags: Schema.Array(Schema.String),
});

/**
 * A manual folder's rules as the Edit folder dialog edits them: the tags
 * every card put in the folder gets, and a search whose matches are filed in
 * it.
 */
export const RulesDraft = Schema.Struct({
  enabled: Schema.Boolean,
  expanded: Schema.Boolean,
  /** Puts focus in the tags once Add a rule shows them. */
  focusTags: Schema.Boolean,
  /** The search whose matches are counted, a moment behind the typed one. */
  preview: Schema.String,
  query: Schema.String,
  tagInput: Schema.String,
  tags: Schema.Array(Schema.String),
  undoError: Schema.NullOr(Schema.String),
  undoing: Schema.Boolean,
});
type Draft = typeof RulesDraft.Type;
type Rules = typeof FolderRules.Type | null | undefined;

export const draftOf = (rules: Rules): Draft => ({
  enabled: rules?.autoFile?.enabled ?? true,
  expanded: Boolean(rules && (rules.autoTags.length > 0 || rules.autoFile)),
  focusTags: false,
  preview: rules?.autoFile?.query ?? "",
  query: rules?.autoFile?.query ?? "",
  tagInput: "",
  tags: rules?.autoTags ?? [],
  undoError: null,
  undoing: false,
});

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const withTag = (tags: readonly string[], tag: string) =>
  tags.some((other) => tagKey(other) === tagKey(tag)) ? tags : [...tags, tag];

// A new auto-tag loses its leading `#`s, as the server saves it.
const typedTag = ({ tagInput, tags }: Draft) => {
  const tag = typedTagName(tagInput);
  // Typed text that cleans to nothing ("#") says "Name the tag".
  const problem = tagInput.trim() ? explainInvalidTagName(tag) : null;
  const atLimit = tags.length >= MAX_FOLDER_AUTO_TAGS;
  return { atLimit, problem, tag: tag && !problem && !atLimit ? tag : null };
};

export const addTypedTag = (draft: Draft): Draft => {
  const { tag } = typedTag(draft);
  return tag
    ? { ...draft, tagInput: "", tags: withTag(draft.tags, tag) }
    : draft;
};

export type RulePreview = V1Result<"previewFolderRule">;
export type RuleRun = V1Result<"getFolderRuleRun">;

/** What the draft would change, and why it can't be saved. */
export const readRules = (
  draft: Draft,
  saved: Rules,
  preview: RulePreview | undefined
) => {
  const query = parseSearchQuery(draft.query).canonical;
  const answer = draft.preview === query ? preview : undefined;
  const { atLimit, problem: tagProblem, tag } = typedTag(draft);
  // A tag still being typed counts, so Save doesn't drop it.
  const tags = tag ? withTag(draft.tags, tag) : draft.tags;
  const queryProblem = answer && "error" in answer ? answer.error : null;
  const savedEnabled = saved?.autoFile?.enabled ?? true;
  const unchanged =
    sameList(tags, saved?.autoTags ?? []) &&
    query === (saved?.autoFile?.query ?? "") &&
    (!query || draft.enabled === savedEnabled);
  const patch: typeof RulesPatch.Type | null = unchanged
    ? null
    : {
        autoFileQuery: query || null,
        autoTags: tags,
        ...(query ? { autoFileEnabled: draft.enabled } : {}),
      };
  return {
    answer,
    atLimit,
    patch,
    problem: tagProblem ?? queryProblem,
    query,
    queryProblem,
    savedEnabled,
    tagProblem,
    tags,
  };
};

const lastRunText = (run: RuleRun, { t: translations }: Translations) => {
  const t = translations("folders.rules");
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

const matchesText = (
  { answer, query, queryProblem }: ReturnType<typeof readRules>,
  i18n: Translations
) => {
  const t = i18n.t("folders.rules");
  if (queryProblem) {
    return translateServerMessage(i18n.t("errors"), queryProblem);
  }
  if (!query) {
    return null;
  }
  if (!answer || "error" in answer) {
    return t("checking");
  }
  return t(answer.capped ? "matchesCapped" : "matches", {
    count: answer.matches,
  });
};

const tagHelpText = (
  { atLimit, tagProblem }: ReturnType<typeof readRules>,
  i18n: Translations
) => {
  if (tagProblem) {
    return translateServerMessage(i18n.t("errors"), tagProblem);
  }
  return atLimit
    ? i18n.t("folders.rules")("tagsLimit", { max: MAX_FOLDER_AUTO_TAGS })
    : null;
};

/** The words and values `FolderRulesFields` shows for the draft. */
export const rulesFields = (
  draft: Draft,
  rules: ReturnType<typeof readRules>,
  run: RuleRun | null | undefined,
  i18n: Translations
): typeof RulesProps.Type => {
  const t = i18n.t("folders.rules");
  const hidden = rules.tags.find((tag) =>
    (HIDDEN_TAG_KEYS as readonly string[]).includes(tagKey(tag))
  );
  return {
    addRule: t("addRule"),
    atTagLimit: rules.atLimit,
    canUndo: Boolean(run?.canUndo),
    enabled: draft.enabled,
    enabledLabel: t("enabledLabel"),
    expanded: draft.expanded,
    fileLabel: t("fileLabel"),
    focusTags: draft.focusTags,
    hiddenWarning: hidden ? t("hiddenWarning", { tag: hidden }) : null,
    isUndoing: draft.undoing,
    lastRunText: run ? lastRunText(run, i18n) : null,
    legend: t("legend"),
    query: draft.query,
    queryHelp: matchesText(rules, i18n),
    queryInvalid: Boolean(rules.queryProblem),
    showEnabled: Boolean(rules.query && !rules.savedEnabled),
    tagHelp: tagHelpText(rules, i18n),
    tagInput: draft.tagInput,
    tagInvalid: Boolean(rules.tagProblem),
    tags: draft.tags.map((tag) => ({ remove: t("removeTag", { tag }), tag })),
    tagsLabel: t("tagsLabel"),
    tagsPlaceholder: t("tagsPlaceholder"),
    undoError:
      draft.undoError &&
      translateServerMessage(i18n.t("errors"), draft.undoError),
    undoLastRun: t("undoLastRun"),
  };
};

import type { TeakTranslator } from "@teak/shared/i18n";
import { parseSearchQuery } from "@teak/shared";
import {
  explainInvalidSmartFolderQuery,
  FOLDER_COLORS,
  FOLDER_ERROR_MESSAGES,
  MAX_SMART_FOLDER_QUERY_LENGTH,
} from "@teak/shared/cards/folders";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { Icon } from "@/components/ui/Icon";
import { skipToken } from "@/lib/appStore";
import { dataOf } from "@/lib/appStore/store";
import { shareQueries, writer } from "@/lib/appStore/ui";
import { Folders } from "@/lib/folderCommands";
import {
  createFolder,
  undoFolderRuleRun,
  updateFolder,
} from "@/lib/folderMutations";
import {
  FollowedRun,
  RuleRuns,
  ruleRunNews,
  runKey,
} from "@/lib/folderRuleRun";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { folderQueries } from "@/lib/queries/folders";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_NAME_INPUT_MAX_LENGTH,
  type FolderSummary,
  folderColorLabel,
  folderNameProblem,
  suggestSmartFolderName,
} from "../../lib/folders";
import { appErrorData, translateServerMessage } from "../../lib/serverErrors";
import {
  FolderRulesFields,
  fieldInput,
  fieldLabel,
  RuleAction,
} from "./FolderRulesFields";
import {
  addTypedTag,
  draftOf,
  FolderRules,
  type RulePreview,
  type RuleRun,
  RulesDraft,
  RulesPatch,
  readRules,
  rulesFields,
} from "./folderRules";

// One dialog is on the page at a time.
const NAME_ID = "folder-name";
const QUERY_ID = "folder-query";
const PREVIEW_DELAY = "300 millis";

const NAME_ERRORS: readonly string[] = [
  FOLDER_ERROR_MESSAGES.DUPLICATE_NAME,
  FOLDER_ERROR_MESSAGES.EMPTY_NAME,
  FOLDER_ERROR_MESSAGES.NAME_TOO_LONG,
  FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS,
];

const RulePreviews = shareQueries("FolderRulePreviews", (query: string) =>
  folderQueries.rulePreview(query ? { query } : skipToken)
);

const Color = Schema.NullOr(Schema.Literals(FOLDER_COLORS));
const Message = UiSchema.TaggedEnum({
  ChangedRule: { action: RuleAction },
  ClickedClose: {},
  Failed: { message: Schema.String, opening: Schema.Finite },
  FailedUndo: { message: Schema.String, opening: Schema.Finite },
  Opened: {},
  PickedColor: { color: Color },
  PreviewDue: { query: Schema.String },
  Saved: {
    id: Schema.String,
    name: Schema.String,
    opening: Schema.Finite,
    /** The run of its rules that this save started. */
    startedRun: Schema.NullOr(Schema.String),
  },
  Submitted: {},
  TypedName: { value: Schema.String },
  TypedQuery: { value: Schema.String },
  Undone: { followed: FollowedRun, opening: Schema.Finite },
});
const Event = UiSchema.TaggedEnum({
  Close: {},
  Saved: { id: Schema.String, name: Schema.String },
});

class SaveFolder extends Command.Service<SaveFolder>()("folders/Save", {
  args: {
    color: Color,
    /** Null makes a new folder. */
    folderId: Schema.NullOr(Schema.String),
    /** The last run of its rules before this save. */
    lastRunId: Schema.NullOr(Schema.String),
    name: Schema.String,
    /** Which opening of the dialog asked. */
    opening: Schema.Finite,
    /** A smart folder's search. */
    query: Schema.NullOr(Schema.String),
    rules: Schema.NullOr(RulesPatch),
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const create = yield* writer(createFolder);
      const update = yield* writer(updateFolder);
      return ({ color, folderId, lastRunId, name, opening, query, rules }) => {
        const saving = folderId
          ? update({
              body: {
                color,
                name,
                ...(query === null ? {} : { query }),
                ...(rules && { ...rules, autoTags: [...rules.autoTags] }),
              },
              params: { folderId },
            })
          : create({
              body: {
                name,
                ...(color ? { color } : {}),
                ...(query === null ? {} : { kind: "smart" as const, query }),
              },
            });
        return saving.pipe(
          Effect.match({
            onFailure: (error) =>
              Message.Failed({
                message:
                  appErrorData(error).message ??
                  words().t("folders.nameDialog")(
                    folderId ? "saveFailed" : "createFailed"
                  ),
                opening,
              }),
            onSuccess: ({ id, name: saved, ruleRunId }) =>
              Message.Saved({
                id,
                name: saved,
                opening,
                startedRun:
                  folderId && ruleRunId !== lastRunId ? ruleRunId : null,
              }),
          })
        );
      };
    })
  );
}

class UndoRun extends Command.Service<UndoRun>()("folders/UndoRun", {
  args: { followed: FollowedRun, opening: Schema.Finite },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const undo = yield* writer(undoFolderRuleRun);
      return ({ followed, opening }) =>
        undo({
          params: { folderId: followed.folderId, runId: followed.runId },
        }).pipe(
          Effect.match({
            onFailure: (error) =>
              Message.FailedUndo({
                message:
                  appErrorData(error).message ??
                  words().t("folders.rules")("undoFailed"),
                opening,
              }),
            onSuccess: () => Message.Undone({ followed, opening }),
          })
        );
    })
  );
}

// Counts a rule's matches once typing pauses.
class SettlePreview extends Command.Service<SettlePreview>()(
  "folders/SettlePreview",
  { args: { query: Schema.String }, mode: "switch", success: Message }
) {
  static readonly layer = this.toLayer(({ query }) =>
    Effect.as(Effect.sleep(PREVIEW_DELAY), Message.PreviewDue({ query }))
  );
}

const Folder = Schema.Struct({
  color: Color,
  id: Schema.String,
  kind: Schema.Literals(["manual", "smart"]),
  name: Schema.String,
  query: Schema.NullOr(Schema.String),
  ruleRunId: Schema.NullOr(Schema.String),
  rules: Schema.NullOr(FolderRules),
});
const shownProps = {
  /** Starts in the search instead of the name. */
  focusQuery: Schema.Boolean,
  /** The folder to edit; null for a new one. */
  folder: Schema.NullOr(Folder),
  /** The search a new smart folder saves; null for a manual folder. */
  query: Schema.NullOr(Schema.String),
  queryNote: Schema.NullOr(Schema.String),
};
const Props = Schema.Struct({ ...shownProps, open: Schema.Boolean });
const Model = Schema.Struct({
  color: Color,
  /** The run of the rules whose news this tells, also once closed. */
  followed: Schema.NullOr(FollowedRun),
  /** Null until it's typed, for a new smart folder's suggested name. */
  name: Schema.NullOr(Schema.String),
  /**
   * How often it opened. An answer to an earlier opening isn't about what
   * the dialog shows now.
   */
  opening: Schema.Finite,
  query: Schema.String,
  rules: RulesDraft,
  saving: Schema.Boolean,
  serverError: Schema.NullOr(Schema.String),
  /** What it opened with, kept while it closes. */
  shown: Schema.Struct(shownProps),
});
type State = typeof Model.Type;

const opened = (
  { focusQuery, folder, query, queryNote }: typeof Props.Type,
  { followed, opening }: Pick<State, "followed" | "opening">
): State => ({
  color: folder?.color ?? null,
  followed,
  name: folder?.name ?? (query === null ? "" : null),
  opening: opening + 1,
  query: folder?.query ?? query ?? "",
  rules: draftOf(folder?.rules),
  saving: false,
  serverError: null,
  shown: { focusQuery, folder, query, queryNote },
});

const isSmartFolder = ({ folder, query }: State["shown"]) =>
  folder ? folder.kind === "smart" : query !== null;

/** What the form would save, and why it can't yet. */
const read = (
  model: State,
  folders: readonly FolderSummary[] | undefined,
  preview: RulePreview | undefined,
  i18n: Translations
) => {
  const { color, serverError, shown } = model;
  const { folder } = shown;
  const smart = isSmartFolder(shown);
  const name =
    model.name ??
    suggestSmartFolderName(shown.query ?? "", i18n.t("lib.folders"));
  const trimmed = name.trim();
  const query = smart ? parseSearchQuery(model.query).canonical : null;
  const rules =
    folder?.kind === "manual"
      ? readRules(model.rules, folder.rules, preview)
      : null;
  const nameProblem = folderNameProblem(folders, trimmed, folder?.id);
  const queryProblem = query ? explainInvalidSmartFolderQuery(query) : null;
  const aboutName = serverError !== null && NAME_ERRORS.includes(serverError);
  const unchanged =
    folder !== null &&
    trimmed === folder.name &&
    color === folder.color &&
    (!smart || query === folder.query) &&
    !rules?.patch;
  const ready =
    Boolean(trimmed) &&
    !(nameProblem || queryProblem || query === "" || rules?.problem) &&
    !(unchanged || model.saving);
  return {
    change: ready
      ? {
          color,
          folderId: folder?.id ?? null,
          lastRunId: folder?.ruleRunId ?? null,
          name: trimmed,
          opening: model.opening,
          query,
          rules: rules?.patch ?? null,
        }
      : null,
    name,
    nameError:
      nameProblem ?? (!(smart || rules) || aboutName ? serverError : null),
    queryError: queryProblem ?? (smart && !aboutName ? serverError : null),
    rules,
    rulesError: rules && !aboutName ? serverError : null,
    smart,
  };
};

type NameDialogTranslator = TeakTranslator<"folders.nameDialog">;

const dialogTitle = (
  t: NameDialogTranslator,
  isRename: boolean,
  isSmart: boolean
) => {
  if (isRename) {
    return isSmart ? t("titleEditSmart") : t("titleEdit");
  }
  return isSmart ? t("titleNewSmart") : t("titleNew");
};

const submitLabel = (
  t: NameDialogTranslator,
  tc: TeakTranslator<"common">,
  isRename: boolean,
  isSmart: boolean
) => {
  if (isRename) {
    return tc("save");
  }
  return isSmart ? t("submitSmart") : t("submitCreate");
};

const dataFrom = (
  model: State,
  answers: {
    folders: readonly FolderSummary[] | undefined;
    lastRun: RuleRun | null | undefined;
    open: boolean;
    preview: RulePreview | undefined;
  },
  i18n: Translations
) => {
  const t = i18n.t("folders.nameDialog");
  const tFolders = i18n.t("lib.folders");
  const tc = i18n.t("common");
  const { focusQuery, folder, queryNote } = model.shown;
  const form = read(model, answers.folders, answers.preview, i18n);
  const said = (message: string | null) =>
    message === null ? null : translateServerMessage(i18n.t("errors"), message);
  const manual = folder ? t("descriptionEdit") : t("descriptionNew");
  return {
    cancel: tc("cancel"),
    close: i18n.t("ui")("close"),
    color: model.color,
    colorLegend: t("colorLegend"),
    colors: [
      { label: tFolders("colors.none"), value: null },
      ...FOLDER_COLORS.map((value) => ({
        label: folderColorLabel(value, tFolders),
        value,
      })),
    ],
    description: form.smart ? t("descriptionSmart") : manual,
    disabled: form.change === null,
    focusQuery,
    isSmart: form.smart,
    name: form.name,
    nameError: said(form.nameError),
    nameLabel: t("nameLabel"),
    namePlaceholder: t("namePlaceholder"),
    open: answers.open,
    query: model.query,
    queryHelp: said(form.queryError) ?? queryNote,
    queryInvalid: Boolean(form.queryError),
    queryLabel: t("searchLabel"),
    rules:
      form.rules && rulesFields(model.rules, form.rules, answers.lastRun, i18n),
    rulesError: said(form.rulesError),
    submit: submitLabel(t, tc, folder !== null, form.smart),
    title: dialogTitle(t, folder !== null, form.smart),
  };
};
type H = Html.H<typeof Message.Type>;
type P = ReturnType<typeof dataFrom>;

function swatches(h: H, p: P) {
  return h.fieldset.class("space-y-2").children(
    h.legend.class("mb-2 text-sm font-medium").children(p.colorLegend),
    h.div.class("flex flex-wrap gap-1.5").children(
      p.colors.map(({ value, label }) => {
        const checked = p.color === value;
        return h.button
          .attrs({
            type: "button",
            title: label,
            "aria-label": label,
            "aria-pressed": checked ? "true" : "false",
          })
          .class(
            "ring-offset-background focus-visible:ring-ring flex size-6 items-center justify-center rounded-full ring-offset-2 transition-shadow outline-none focus-visible:ring-2",
            value
              ? FOLDER_DOT_CLASSES[value]
              : "border-muted-foreground/50 border-[1.5px] border-dashed",
            checked && "ring-foreground/70 ring-2"
          )
          .on("click", Message.PickedColor({ color: value }))
          .children(
            checked &&
              Icon(h, Check, {
                class: value ? "size-3 text-white" : "size-3 text-foreground",
              })
          );
      })
    )
  );
}

function nameInput(h: H, p: P) {
  return h.input
    .attrs({
      id: NAME_ID,
      "data-slot": "input",
      autocomplete: "off",
      maxlength: String(FOLDER_NAME_INPUT_MAX_LENGTH),
      placeholder: p.namePlaceholder,
      "aria-describedby": p.nameError ? `${NAME_ID}-error` : undefined,
      "aria-invalid": p.nameError ? "true" : undefined,
    })
    .class(fieldInput, "text-base")
    .value(p.name)
    .on("input", ({ value }) => Message.TypedName({ value }));
}

function queryInput(h: H, p: P) {
  return h.textarea
    .attrs({
      id: QUERY_ID,
      "data-slot": "textarea",
      autocapitalize: "off",
      autocomplete: "off",
      autocorrect: "off",
      spellcheck: "false",
      rows: "2",
      maxlength: String(MAX_SMART_FOLDER_QUERY_LENGTH * 2),
      placeholder: "tag:design type:link",
      "aria-describedby": p.queryHelp ? `${QUERY_ID}-help` : undefined,
      "aria-invalid": p.queryInvalid ? "true" : undefined,
    })
    .class(
      "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:ring-destructive/40 flex field-sizing-content max-h-32 min-h-0 w-full resize-none rounded-xl border bg-transparent px-3 py-2 font-mono text-[13px] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] md:text-sm"
    )
    .value(p.query)
    .on("input", ({ value }) => Message.TypedQuery({ value }))
    .on(
      "keydown",
      ({ key, shift, composing }) =>
        key === "Enter" && !shift && !composing
          ? Message.Submitted()
          : undefined,
      { preventDefault: true }
    );
}

function dialog(h: H, p: P) {
  return Dialog(h, {
    props: { open: p.open, modal: true },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => Message.ClickedClose(),
      Settled: () => undefined,
    },
    view: (d) => {
      const name = nameInput(h, p);
      const query = queryInput(h, p);
      const focusSearch = p.isSmart && p.focusQuery;
      const header = h.div
        .class("flex flex-col gap-2 text-center sm:text-left")
        .children(
          d.title(h.h2.class("text-lg/none font-semibold")).children(p.title),
          d
            .description(
              h.p.class(
                "text-muted-foreground text-sm",
                !p.isSmart && "sr-only"
              )
            )
            .children(p.description)
        );
      const footer = h.div
        .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
        .children(
          d
            .close(
              h.button
                .attr("type", "button")
                .class(buttonVariants({ variant: "outline" }))
            )
            .children(p.cancel),
          h.button
            .attr("type", "submit")
            .class(buttonVariants())
            .disabled(p.disabled)
            .children(p.submit)
        );
      const form = h.form
        .class("space-y-5")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.div.class("space-y-2").children(
            h.label
              .attr("for", NAME_ID)
              .class(fieldLabel)
              .children(p.nameLabel),
            focusSearch ? name : d.initialFocus(name),
            p.nameError &&
              h.p
                .attrs({ id: `${NAME_ID}-error`, role: "alert" })
                .class("text-destructive text-sm")
                .children(p.nameError)
          ),
          p.isSmart &&
            h.div.class("space-y-2").children(
              h.label
                .attr("for", QUERY_ID)
                .class(fieldLabel)
                .children(p.queryLabel),
              focusSearch ? d.initialFocus(query) : query,
              p.queryHelp &&
                h.p
                  .attrs({
                    id: `${QUERY_ID}-help`,
                    role: p.queryInvalid ? "alert" : undefined,
                  })
                  .class(
                    "text-sm",
                    p.queryInvalid
                      ? "text-destructive"
                      : "text-muted-foreground"
                  )
                  .children(p.queryHelp)
            ),
          swatches(h, p),
          p.rules &&
            FolderRulesFields(h, {
              props: p.rules,
              onEmit: (action) => Message.ChangedRule({ action }),
            }),
          p.rulesError &&
            h.p
              .attr("role", "alert")
              .class("text-destructive text-sm")
              .children(p.rulesError),
          footer
        );
      const close = d
        .close(
          h.button
            .attrs({ "aria-label": p.close, "data-slot": "dialog-close" })
            .class(
              "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 absolute top-4 right-4 inline-flex size-8 items-center justify-center rounded-full transition-colors outline-none focus-visible:ring-[3px]"
            )
        )
        .children(Icon(h, X, { class: "size-4" }));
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
              d
                .viewport(h.div.class(dialogViewport))
                .children(
                  d
                    .popup(
                      h.div
                        .attr("data-slot", "dialog-content")
                        .class(
                          dialogPopup,
                          "grid max-h-[calc(100dvh-2rem)] gap-4 overflow-y-auto p-6",
                          p.rules ? "sm:max-w-md" : "sm:max-w-sm"
                        )
                    )
                    .children(header, form, close)
                )
            )
        );
    },
  });
}

const changeRules = (
  rules: State["rules"],
  action: typeof RuleAction.Type
): State["rules"] => {
  switch (action._tag) {
    case "AddTag":
      return addTypedTag(rules);
    case "Enabled":
      return { ...rules, enabled: action.checked };
    case "Expand":
      return { ...rules, expanded: true, focusTags: true };
    case "FileQuery":
      return { ...rules, query: action.value };
    case "RemoveTag":
      return {
        ...rules,
        tags: rules.tags.filter((tag) => tag !== action.tag),
      };
    case "TagInput":
      return { ...rules, tagInput: action.value };
    default:
      return rules;
  }
};

/** Makes a folder, or edits one's name, color, search and rules. */
export const FolderDialog = Html.component({
  name: "FolderNameDialog",
  props: Props,
  model: Model,
  message: Message,
  events: Event,
  reads: {
    folders: Folders,
    i18n: I18n,
    lastRun: {
      provider: RuleRuns,
      select: ({ shown: { folder } }, { open }) =>
        open && folder?.kind === "manual"
          ? runKey(folder.id, folder.ruleRunId)
          : "",
    },
    preview: {
      provider: RulePreviews,
      select: ({ rules, shown }, { open }) =>
        open && shown.folder?.kind === "manual" ? rules.preview : "",
    },
  },
})
  .make({
    init: ($) => opened($.props, { followed: null, opening: 0 }),
    onPropsChange: (next, prev) =>
      next.open &&
      (!prev.open ||
        next.folder?.id !== prev.folder?.id ||
        next.query !== prev.query)
        ? Message.Opened()
        : undefined,
    update: {
      ChangedRule: ($, { action }) => {
        const { rules, shown } = $.model;
        const changed = changeRules(rules, action);
        if (action._tag === "Expand") {
          return $.evolve({ rules: changed });
        }
        if (action._tag !== "Undo") {
          const next = $.evolve({ rules: changed, serverError: null });
          return action._tag === "FileQuery"
            ? next.run(
                SettlePreview.make({
                  query: parseSearchQuery(action.value).canonical,
                })
              )
            : next;
        }
        const run = dataOf($.reads.lastRun);
        return run && shown.folder && !rules.undoing
          ? $.evolve({
              rules: { ...rules, undoError: null, undoing: true },
            }).run(
              UndoRun.make({
                followed: {
                  folderId: shown.folder.id,
                  name: shown.folder.name,
                  runId: run.id,
                },
                opening: $.model.opening,
              })
            )
          : $.model;
      },
      ClickedClose: ($) => $.emit(Event.Close()),
      Failed: ($, { message, opening }) =>
        opening === $.model.opening
          ? $.evolve({ saving: false, serverError: message })
          : $.model,
      FailedUndo: ($, { message, opening }) =>
        opening === $.model.opening
          ? $.evolve({
              rules: { ...$.model.rules, undoError: message, undoing: false },
            })
          : $.model,
      Opened: ($) => $.set(opened($.props, $.model)),
      PickedColor: ($, { color }) => $.evolve({ color }),
      PreviewDue: ($, { query }) =>
        $.evolve({ rules: { ...$.model.rules, preview: query } }),
      Saved: ($, { id, name, opening, startedRun }) => {
        const followed = startedRun
          ? { folderId: id, name, runId: startedRun }
          : $.model.followed;
        const next =
          opening === $.model.opening
            ? $.evolve({ followed, saving: false }).emit(Event.Close())
            : $.evolve({ followed });
        return next.emit(Event.Saved({ id, name }));
      },
      Submitted: ($) => {
        const { folders, i18n, preview } = $.reads;
        const { change } = read(
          $.model,
          dataOf(folders),
          dataOf(preview),
          i18n
        );
        return change && $.props.open
          ? $.evolve({ saving: true, serverError: null }).run(
              SaveFolder.make(change)
            )
          : $.model;
      },
      TypedName: ($, { value }) => $.evolve({ name: value, serverError: null }),
      TypedQuery: ($, { value }) =>
        $.evolve({
          query: value.replace(/\s*\n\s*/g, " "),
          serverError: null,
        }),
      Undone: ($, { followed, opening }) =>
        opening === $.model.opening
          ? $.evolve({
              followed,
              rules: { ...$.model.rules, undoing: false },
            }).emit(Event.Close())
          : $.evolve({ followed }),
    },
    view: (h, model) => {
      const { folders, i18n, lastRun, preview } = h.reads;
      return dialog(
        h,
        dataFrom(
          model,
          {
            folders: dataOf(folders),
            lastRun: dataOf(lastRun),
            open: h.props.open,
            preview: dataOf(preview),
          },
          i18n
        )
      );
    },
    subscriptions: ({ model }) => [
      model.followed !== null && ruleRunNews(model.followed),
    ],
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(SaveFolder.layer, SettlePreview.layer, UndoRun.layer)
    )
  );

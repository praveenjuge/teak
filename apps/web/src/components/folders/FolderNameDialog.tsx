import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { parseSearchQuery } from "@teak/shared";
import {
  explainInvalidSmartFolderQuery,
  FOLDER_COLORS,
  FOLDER_ERROR_MESSAGES,
  type FolderColor,
  MAX_SMART_FOLDER_QUERY_LENGTH,
} from "@teak/shared/folders";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { Check, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { useCreateFolder, useUpdateFolder } from "@/hooks/useFolderMutations";
import { useFolderRuleRunToast } from "@/hooks/useFolderRuleRunToast";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useScoped } from "@/lib/scoped";
import { useFolders } from "../../hooks/useFolders";
import { useSingleFlight } from "../../hooks/useSingleFlight";
import {
  FOLDER_DOT_CLASSES,
  FOLDER_NAME_INPUT_MAX_LENGTH,
  type FolderSummary,
  folderColorLabel,
  folderNameProblem,
  suggestSmartFolderName,
} from "../../lib/folders";

import { appErrorData } from "../../lib/serverErrors";

import {
  FolderRulesFields,
  fieldInput,
  fieldLabel,
  RuleAction,
  RulesProps,
  useFolderRulesFields,
  useFolderRulesForm,
} from "./FolderRulesFields";

interface FolderNameDialogProps {
  focusQuery?: boolean;
  folder?: FolderSummary | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (folder: FolderSummary) => void;
  open: boolean;
  query?: string;
  queryNote?: string;
}

export function FolderNameDialog({
  folder,
  focusQuery = false,
  open,
  onOpenChange,
  onSaved,
  query: initialQuery,
  queryNote,
}: FolderNameDialogProps) {
  const t = useTranslations("folders.nameDialog");
  const tFolders = useTranslations("lib.folders");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const inputId = useId();
  const queryId = useId();
  const folders = useFolders();
  const createFolder = useCreateFolder();
  const updateFolder = useUpdateFolder();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [color, setColor] = useState<FolderColor | undefined>(undefined);
  const [serverError, setServerError] = useState<string | null>(null);
  const isRename = Boolean(folder);
  const isSmart = folder ? folder.kind === "smart" : initialQuery !== undefined;
  const rules = useFolderRulesForm(folder, open);
  const followRuleRun = useFolderRuleRunToast();

  useScoped(
    () =>
      Effect.sync(() => {
        if (open) {
          setName(
            folder?.name ??
              (initialQuery === undefined
                ? ""
                : suggestSmartFolderName(initialQuery, tFolders))
          );
          setQuery(folder?.query ?? initialQuery ?? "");
          setColor(folder?.color ?? undefined);
          setServerError(null);
        }
      }),
    [folder, initialQuery, open, tFolders]
  );

  const trimmed = name.trim();
  const canonicalQuery = isSmart ? parseSearchQuery(query).canonical : "";
  const problem = folderNameProblem(folders, trimmed, folder?.id);
  const queryIncomplete = isSmart && !canonicalQuery;
  const queryProblem =
    isSmart && canonicalQuery
      ? explainInvalidSmartFolderQuery(canonicalQuery)
      : null;
  const serverErrorIsAboutName =
    serverError !== null &&
    (NAME_ERRORS as readonly string[]).includes(serverError);
  const error =
    problem ??
    (!(isSmart || rules.active) || serverErrorIsAboutName ? serverError : null);
  const queryError =
    queryProblem ?? (isSmart && !serverErrorIsAboutName ? serverError : null);
  const unchanged =
    isRename &&
    trimmed === folder?.name &&
    color === folder?.color &&
    (!isSmart || canonicalQuery === folder?.query) &&
    rules.unchanged;
  const canSubmit =
    Boolean(trimmed) &&
    !problem &&
    !queryProblem &&
    !queryIncomplete &&
    !rules.problem &&
    !unchanged;

  const [submit, isSaving] = useSingleFlight(() => {
    if (!canSubmit) {
      return Effect.void;
    }
    setServerError(null);
    const saving = folder
      ? updateFolder({
          folderId: folder.id,
          name: trimmed,
          color: color ?? null,
          ...(isSmart ? { query: canonicalQuery } : {}),
          ...rules.patch(),
        })
      : createFolder({
          name: trimmed,
          ...(color ? { color } : {}),
          ...(isSmart ? { kind: "smart" as const, query: canonicalQuery } : {}),
        });
    return saving.pipe(
      Effect.matchEffect({
        onFailure: (caught) =>
          Effect.sync(() =>
            setServerError(
              appErrorData(caught).message ??
                (isRename ? t("saveFailed") : t("createFailed"))
            )
          ),
        onSuccess: (saved) =>
          Effect.sync(() => {
            onOpenChange(false);
            onSaved?.(saved);
            if (
              folder &&
              saved.ruleRunId &&
              saved.ruleRunId !== folder.ruleRunId
            ) {
              followRuleRun({
                folderId: folder.id,
                name: saved.name,
                runId: saved.ruleRunId,
              });
            }
          }),
      })
    );
  });

  const ui = useTranslations("ui");
  const fields = useFolderRulesFields({
    form: rules,
    onChange: () => setServerError(null),
    onUndone: (runId) => {
      onOpenChange(false);
      if (folder) {
        followRuleRun({ folderId: folder.id, name: folder.name, runId });
      }
    },
  });

  const manualDescription = isRename
    ? t("descriptionEdit")
    : t("descriptionNew");
  function onEmit(action: typeof Action.Type) {
    switch (action._tag) {
      case "Close":
        onOpenChange(false);
        break;
      case "Submit":
        if (open && !isSaving) {
          submit();
        }
        break;
      case "Name":
        setName(action.value);
        setServerError(null);
        break;
      case "Query":
        setQuery(action.value.replace(/\s*\n\s*/g, " "));
        setServerError(null);
        break;
      case "Color":
        setColor(action.color ?? undefined);
        break;
      case "Rule":
        fields.onEmit(action.action);
        break;
      default:
        break;
    }
  }

  return (
    <EffectView
      component={FolderDialog}
      onEmit={onEmit}
      props={{
        open,
        title: dialogTitle(t, isRename, isSmart),
        description: isSmart ? t("descriptionSmart") : manualDescription,
        inputId,
        queryId,
        focusQuery,
        isSmart,
        name,
        query,
        nameLabel: t("nameLabel"),
        namePlaceholder: t("namePlaceholder"),
        nameError: error ? errors.byEnglishMessage(error) : null,
        queryLabel: t("searchLabel"),
        queryInvalid: Boolean(queryError),
        queryHelp: queryError
          ? errors.byEnglishMessage(queryError)
          : (queryNote ?? null),
        colorLegend: t("colorLegend"),
        color: color ?? null,
        colors: [
          { value: null, label: tFolders("colors.none") },
          ...FOLDER_COLORS.map((value) => ({
            value,
            label: folderColorLabel(value, tFolders),
          })),
        ],
        rules: rules.active ? fields.props : null,
        rulesError:
          serverError && rules.active && !serverErrorIsAboutName
            ? errors.byEnglishMessage(serverError)
            : null,
        cancel: tc("cancel"),
        close: ui("close"),
        submit: submitLabel(t, tc, isRename, isSmart),
        disabled: !canSubmit || isSaving,
      }}
    />
  );
}

const NAME_ERRORS = [
  FOLDER_ERROR_MESSAGES.DUPLICATE_NAME,
  FOLDER_ERROR_MESSAGES.EMPTY_NAME,
  FOLDER_ERROR_MESSAGES.NAME_TOO_LONG,
  FOLDER_ERROR_MESSAGES.TOO_MANY_FOLDERS,
] as const;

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

const Color = Schema.NullOr(Schema.Literals(FOLDER_COLORS));
const Action = UiSchema.TaggedEnum({
  Close: {},
  Submit: {},
  Name: { value: Schema.String },
  Query: { value: Schema.String },
  Color: { color: Color },
  Rule: { action: RuleAction },
});
const optionalText = Schema.NullOr(Schema.String);
const Props = Schema.Struct({
  open: Schema.Boolean,
  title: Schema.String,
  description: Schema.String,
  inputId: Schema.String,
  queryId: Schema.String,
  focusQuery: Schema.Boolean,
  isSmart: Schema.Boolean,
  name: Schema.String,
  query: Schema.String,
  nameLabel: Schema.String,
  namePlaceholder: Schema.String,
  nameError: optionalText,
  queryLabel: Schema.String,
  queryInvalid: Schema.Boolean,
  queryHelp: optionalText,
  colorLegend: Schema.String,
  color: Color,
  colors: Schema.Array(Schema.Struct({ value: Color, label: Schema.String })),
  rules: Schema.NullOr(RulesProps),
  rulesError: optionalText,
  cancel: Schema.String,
  close: Schema.String,
  submit: Schema.String,
  disabled: Schema.Boolean,
});
type H = Html.H<typeof Action.Type>;
type P = typeof Props.Type;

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
          .on("click", Action.Color({ color: value }))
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
      id: p.inputId,
      "data-slot": "input",
      autocomplete: "off",
      maxlength: String(FOLDER_NAME_INPUT_MAX_LENGTH),
      placeholder: p.namePlaceholder,
      "aria-describedby": p.nameError ? `${p.inputId}-error` : undefined,
      "aria-invalid": p.nameError ? "true" : undefined,
    })
    .class(fieldInput, "text-base")
    .value(p.name)
    .on("input", ({ value }) => Action.Name({ value }));
}

function queryInput(h: H, p: P) {
  return h.textarea
    .attrs({
      id: p.queryId,
      "data-slot": "textarea",
      autocapitalize: "off",
      autocomplete: "off",
      autocorrect: "off",
      spellcheck: "false",
      rows: "2",
      maxlength: String(MAX_SMART_FOLDER_QUERY_LENGTH * 2),
      placeholder: "tag:design type:link",
      "aria-describedby": p.queryHelp ? `${p.queryId}-help` : undefined,
      "aria-invalid": p.queryInvalid ? "true" : undefined,
    })
    .class(
      "border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:bg-input/30 dark:aria-invalid:ring-destructive/40 flex field-sizing-content max-h-32 min-h-0 w-full resize-none rounded-xl border bg-transparent px-3 py-2 font-mono text-[13px] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] md:text-sm"
    )
    .value(p.query)
    .on("input", ({ value }) => Action.Query({ value }))
    .on(
      "keydown",
      ({ key, shift, composing }) =>
        key === "Enter" && !shift && !composing ? Action.Submit() : undefined,
      { preventDefault: true }
    );
}

const FolderDialog = Html.component({
  name: "FolderNameDialog",
  props: Props,
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, action) =>
    action._tag === "Submit" && $.props.disabled ? $.model : $.emit(action),
  view: (h) => {
    const p = h.props;
    return Dialog(h, {
      props: { open: p.open, modal: true },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Action.Close(),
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
          .on("submit", Action.Submit(), { preventDefault: true })
          .children(
            h.div.class("space-y-2").children(
              h.label
                .attr("for", p.inputId)
                .class(fieldLabel)
                .children(p.nameLabel),
              focusSearch ? name : d.initialFocus(name),
              p.nameError &&
                h.p
                  .attrs({ id: `${p.inputId}-error`, role: "alert" })
                  .class("text-destructive text-sm")
                  .children(p.nameError)
            ),
            p.isSmart &&
              h.div.class("space-y-2").children(
                h.label
                  .attr("for", p.queryId)
                  .class(fieldLabel)
                  .children(p.queryLabel),
                focusSearch ? d.initialFocus(query) : query,
                p.queryHelp &&
                  h.p
                    .attrs({
                      id: `${p.queryId}-help`,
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
                onEmit: (action) => Action.Rule({ action }),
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
  },
});

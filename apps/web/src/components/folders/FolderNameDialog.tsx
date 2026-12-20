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
import { Effect } from "effect";
import { useId, useState } from "react";
import { Check } from "vadivam-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { isImeComposing } from "../../lib/keyboardShortcuts";
import { appErrorData } from "../../lib/serverErrors";
import { cn } from "../../lib/utils";
import { FolderRulesFields, useFolderRulesForm } from "./FolderRulesFields";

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

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={rules.active ? "sm:max-w-md" : "sm:max-w-sm"}>
        <DialogHeader>
          <DialogTitle>{dialogTitle(t, isRename, isSmart)}</DialogTitle>
          <DialogDescription className={isSmart ? undefined : "sr-only"}>
            {isSmart ? t("descriptionSmart") : null}
            {!isSmart && isRename && t("descriptionEdit")}
            {!(isSmart || isRename) && t("descriptionNew")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={inputId}>{t("nameLabel")}</Label>
            <Input
              aria-describedby={error ? `${inputId}-error` : undefined}
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              autoFocus={!focusQuery}
              id={inputId}
              maxLength={FOLDER_NAME_INPUT_MAX_LENGTH}
              onChange={(event) => {
                setName(event.target.value);
                setServerError(null);
              }}
              placeholder={t("namePlaceholder")}
              value={name}
            />
            {error ? (
              <p
                className="text-destructive text-sm"
                id={`${inputId}-error`}
                role="alert"
              >
                {errors.byEnglishMessage(error)}
              </p>
            ) : null}
          </div>
          {isSmart ? (
            <div className="space-y-2">
              <Label htmlFor={queryId}>{t("searchLabel")}</Label>
              <Textarea
                aria-describedby={
                  queryError || queryNote ? `${queryId}-help` : undefined
                }
                aria-invalid={queryError ? true : undefined}
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                autoFocus={focusQuery}
                className="max-h-32 min-h-0 resize-none font-mono text-[13px] md:text-sm"
                id={queryId}
                maxLength={MAX_SMART_FOLDER_QUERY_LENGTH * 2}
                onChange={(event) => {
                  setQuery(event.target.value.replace(/\s*\n\s*/g, " "));
                  setServerError(null);
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !isImeComposing(event)
                  ) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                // biome-ignore lint/plugin: search syntax, which stays English.
                placeholder="tag:design type:link"
                rows={2}
                spellCheck={false}
                value={query}
              />
              {queryError || queryNote ? (
                <p
                  className={cn(
                    "text-sm",
                    queryError ? "text-destructive" : "text-muted-foreground"
                  )}
                  id={`${queryId}-help`}
                  role={queryError ? "alert" : undefined}
                >
                  {queryError
                    ? errors.byEnglishMessage(queryError)
                    : (queryNote ?? null)}
                </p>
              ) : null}
            </div>
          ) : null}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">
              {t("colorLegend")}
            </legend>
            <div className="flex flex-wrap gap-1.5">
              <ColorSwatch
                checked={color === undefined}
                label={tFolders("colors.none")}
                onSelect={() => setColor(undefined)}
              />
              {FOLDER_COLORS.map((option) => (
                <ColorSwatch
                  checked={color === option}
                  color={option}
                  key={option}
                  label={folderColorLabel(option, tFolders)}
                  onSelect={() => setColor(option)}
                />
              ))}
            </div>
          </fieldset>
          {rules.active ? (
            <FolderRulesFields
              form={rules}
              onChange={() => setServerError(null)}
              onUndone={(runId) => {
                onOpenChange(false);
                if (folder) {
                  followRuleRun({
                    folderId: folder.id,
                    name: folder.name,
                    runId,
                  });
                }
              }}
            />
          ) : null}
          {serverError && rules.active && !serverErrorIsAboutName ? (
            <p className="text-destructive text-sm" role="alert">
              {errors.byEnglishMessage(serverError)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {tc("cancel")}
            </Button>
            <Button disabled={!canSubmit || isSaving} type="submit">
              {submitLabel(t, tc, isRename, isSmart)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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

function ColorSwatch({
  checked,
  color,
  label,
  onSelect,
}: {
  checked: boolean;
  color?: FolderColor;
  label: string;
  onSelect: () => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={checked}
      className={cn(
        "ring-offset-background focus-visible:ring-ring flex size-6 items-center justify-center rounded-full ring-offset-2 transition-shadow outline-none focus-visible:ring-2",
        color
          ? FOLDER_DOT_CLASSES[color]
          : "border-muted-foreground/50 border-[1.5px] border-dashed",
        checked && "ring-foreground/70 ring-2"
      )}
      onClick={onSelect}
      title={label}
      type="button"
    >
      {checked ? (
        <Check
          aria-hidden="true"
          className={cn("size-3", color ? "text-white" : "text-foreground")}
        />
      ) : null}
    </button>
  );
}

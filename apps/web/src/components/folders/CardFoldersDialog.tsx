import type { Id } from "@teak/api/appApi/model";
import { useTranslations } from "@teak/i18n/react";
import { MAX_FOLDERS_PER_CARD } from "@teak/shared/folders";
import { Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { Check, Plus, Search } from "vadivam-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSetCardFolders } from "@/hooks/useCardMutations";
import { useCreateFolder } from "@/hooks/useFolderMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { fire } from "@/lib/scoped";
import { useFolders } from "../../hooks/useFolders";
import { useSingleFlight } from "../../hooks/useSingleFlight";
import {
  FOLDER_NAME_INPUT_MAX_LENGTH,
  filterFolders,
  manualFolders,
  newFolderOption,
} from "../../lib/folders";
import { isImeComposing } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { FolderDot } from "./FolderDot";

interface CardFoldersDialogProps {
  cardId: string | null;
  folderIds: readonly string[];
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

export function CardFoldersDialog({
  cardId,
  folderIds,
  open,
  onOpenChange,
}: CardFoldersDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="gap-0 p-0 sm:max-w-sm">
        <CardFoldersChecklist cardId={cardId} initialFolderIds={folderIds} />
      </DialogContent>
    </Dialog>
  );
}

function CardFoldersChecklist({
  cardId,
  initialFolderIds,
}: {
  cardId: string | null;
  initialFolderIds: readonly string[];
}) {
  const t = useTranslations("folders.cardFolders");
  const tList = useTranslations("folders.list");
  const errors = useServerErrors();
  const folders = useFolders();
  const createFolder = useCreateFolder();
  const setCardFolders = useSetCardFolders();
  const [query, setQuery] = useState("");
  const [checked, setCheckedState] = useState(() => [...initialFolderIds]);
  const checkedRef = useRef(checked);
  const setChecked = (next: string[]) => {
    checkedRef.current = next;
    setCheckedState(next);
  };
  const [error, setError] = useState<string | null>(null);

  const visible = useMemo(
    () => filterFolders(manualFolders(folders ?? []), query),
    [folders, query]
  );
  const trimmed = query.trim();
  const newFolder = newFolderOption(folders, trimmed);
  const canCreate = newFolder === "create";

  const save = (next: string[]) =>
    Effect.suspend(() => {
      if (!cardId) {
        return Effect.void;
      }
      const previous = checkedRef.current;
      setChecked(next);
      setError(null);
      return setCardFolders({
        cardId: cardId as string,
        folderIds: next as Id<"folders">[],
      }).pipe(
        Effect.asVoid,
        Effect.catch((caught) =>
          Effect.sync(() => {
            setChecked(previous);
            setError(errors.message(caught, t("changeFailed")));
          })
        )
      );
    });

  const toggle = (folderId: string) => {
    const current = checkedRef.current;
    if (current.includes(folderId)) {
      fire(save(current.filter((id) => id !== folderId)));
      return;
    }
    if (current.length >= MAX_FOLDERS_PER_CARD) {
      setError(errors.byKey("folders.TOO_MANY_FOLDERS_ON_CARD"));
      return;
    }
    fire(save([...current, folderId]));
  };

  const [create] = useSingleFlight(() =>
    Effect.gen(function* () {
      if (!canCreate) {
        return;
      }
      if (checkedRef.current.length >= MAX_FOLDERS_PER_CARD) {
        setError(errors.byKey("folders.TOO_MANY_FOLDERS_ON_CARD"));
        return;
      }
      const folder = yield* createFolder({ name: trimmed }).pipe(
        Effect.tapError((caught) =>
          Effect.sync(() =>
            setError(errors.message(caught, tList("createFailed")))
          )
        )
      );
      setQuery("");
      yield* save([...checkedRef.current, folder.id]);
    }).pipe(Effect.ignore)
  );

  return (
    <>
      <DialogHeader className="px-5 pt-5 pb-3">
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>
          {checked.length === 0
            ? t("notInFolder")
            : t("inFolders", { count: checked.length })}
        </DialogDescription>
      </DialogHeader>
      <div className="relative border-y">
        <Search
          aria-hidden="true"
          className="text-muted-foreground pointer-events-none absolute top-1/2 left-5 size-4 -translate-y-1/2"
        />
        <Input
          aria-label={tList("searchLabel")}
          autoFocus
          className="h-11 rounded-none border-0 pl-11 shadow-none focus-visible:ring-0"
          maxLength={FOLDER_NAME_INPUT_MAX_LENGTH}
          onChange={(event) => {
            setQuery(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isImeComposing(event)) {
              return;
            }
            event.preventDefault();
            if (visible.length === 1) {
              toggle(visible[0].id);
            } else if (canCreate) {
              void create();
            }
          }}
          placeholder={tList("searchPlaceholder")}
          value={query}
        />
      </div>
      <ul
        aria-label={tList("listLabel")}
        className="max-h-72 overflow-y-auto p-1.5"
      >
        {folders === undefined && (
          <li className="text-muted-foreground px-3 py-6 text-center text-sm">
            {tList("loading")}
          </li>
        )}
        {folders !== undefined && visible.length === 0 && !canCreate && (
          <li className="text-muted-foreground px-3 py-6 text-center text-sm">
            {trimmed ? tList("noMatch") : tList("noFolders")}
          </li>
        )}
        {visible.map((folder) => {
          const isChecked = checked.includes(folder.id);
          return (
            <li key={folder.id}>
              <button
                aria-pressed={isChecked}
                className="hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none"
                onClick={() => toggle(folder.id)}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
                    isChecked
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input"
                  )}
                >
                  {isChecked && <Check className="size-3" />}
                </span>
                <FolderDot color={folder.color} />
                <span className="min-w-0 flex-1 truncate" title={folder.name}>
                  {folder.name}
                </span>
              </button>
            </li>
          );
        })}
        {canCreate ? (
          <li>
            <button
              className="hover:bg-accent focus-visible:bg-accent flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm outline-none"
              onClick={() => void create()}
              type="button"
            >
              <Plus
                aria-hidden="true"
                className="text-muted-foreground size-4"
              />
              <span className="min-w-0 flex-1 truncate">
                {tList("createNamed", { name: trimmed })}
              </span>
            </button>
          </li>
        ) : null}
      </ul>
      {error || newFolder === "limit" ? (
        <p className="text-destructive border-t px-5 py-3 text-sm" role="alert">
          {error ?? errors.byKey("folders.TOO_MANY_FOLDERS")}
        </p>
      ) : null}
    </>
  );
}

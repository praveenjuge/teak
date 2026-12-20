import type { Id } from "@teak/api/appApi/model";
import { useTranslations } from "@teak/i18n/react";
import { MAX_FOLDERS_PER_CARD } from "@teak/shared/folders";
import { Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { useSetCardFolders } from "@/hooks/useCardMutations";
import { useCreateFolder } from "@/hooks/useFolderMutations";
import { useFolders } from "@/hooks/useFolders";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { filterFolders, manualFolders, newFolderOption } from "@/lib/folders";
import { fire } from "@/lib/scoped";
import { FolderChooser } from "./FolderChooser";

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
  return open ? (
    <CardFoldersChecklist
      cardId={cardId}
      initialFolderIds={folderIds}
      key={cardId}
      onOpenChange={onOpenChange}
    />
  ) : null;
}

function CardFoldersChecklist({
  cardId,
  initialFolderIds,
  onOpenChange,
}: {
  cardId: string | null;
  initialFolderIds: readonly string[];
  onOpenChange: (open: boolean) => void;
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

  const [create, isCreating] = useSingleFlight(() =>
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
    <FolderChooser
      busy={isCreating}
      canCreate={canCreate}
      checked={checked}
      description={
        checked.length === 0
          ? t("notInFolder")
          : t("inFolders", { count: checked.length })
      }
      error={
        error ??
        (newFolder === "limit"
          ? errors.byKey("folders.TOO_MANY_FOLDERS")
          : null)
      }
      folders={visible}
      loading={folders === undefined}
      onChoose={(folder) => toggle(folder.id)}
      onClose={() => onOpenChange(false)}
      onCreate={create}
      onQuery={(value) => {
        setQuery(value);
        setError(null);
      }}
      query={query}
      title={t("title")}
    />
  );
}

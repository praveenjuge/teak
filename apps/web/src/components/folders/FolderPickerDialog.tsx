import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useMemo, useState } from "react";
import { useCreateFolder } from "@/hooks/useFolderMutations";
import { useFolders } from "@/hooks/useFolders";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import {
  type FolderSummary,
  filterFolders,
  manualFolders,
  newFolderOption,
} from "@/lib/folders";
import { FolderChooser } from "./FolderChooser";

interface FolderPickerDialogProps {
  excludeFolderId?: string;
  mode: "add" | "move";
  onOpenChange: (open: boolean) => void;
  onPick: (folder: FolderSummary) => void;
  open: boolean;
  selectedCount: number;
}

export function FolderPickerDialog(props: FolderPickerDialogProps) {
  return props.open ? <OpenPicker {...props} /> : null;
}

function OpenPicker({
  excludeFolderId,
  mode,
  onOpenChange,
  onPick,
  selectedCount,
}: FolderPickerDialogProps) {
  const t = useTranslations("folders.picker");
  const tList = useTranslations("folders.list");
  const errors = useServerErrors();

  const folders = useFolders();
  const createFolder = useCreateFolder();
  const [query, setQuery] = useState("");

  const [error, setError] = useState<string | null>(null);

  const matches = useMemo(
    () =>
      filterFolders(manualFolders(folders ?? []), query).filter(
        (folder) => folder.id !== excludeFolderId
      ),
    [excludeFolderId, folders, query]
  );
  const trimmed = query.trim();
  const newFolder = newFolderOption(folders, trimmed);
  const canCreate = newFolder === "create";

  const pick = (folder: FolderSummary) => {
    onOpenChange(false);
    onPick(folder);
  };

  const [create, isCreating] = useSingleFlight(() => {
    if (!canCreate) {
      return Effect.void;
    }
    setError(null);
    return createFolder({ name: trimmed }).pipe(
      Effect.matchEffect({
        onFailure: (caught) =>
          Effect.sync(() =>
            setError(errors.message(caught, tList("createFailed")))
          ),
        onSuccess: (folder) => Effect.sync(() => pick(folder)),
      })
    );
  });

  return (
    <FolderChooser
      busy={isCreating}
      canCreate={canCreate}
      description={t("description")}
      error={
        error ??
        (newFolder === "limit"
          ? errors.byKey("folders.TOO_MANY_FOLDERS")
          : null)
      }
      folders={matches}
      loading={folders === undefined}
      onChoose={pick}
      onClose={() => onOpenChange(false)}
      onCreate={create}
      onQuery={(value) => {
        setQuery(value);
        setError(null);
      }}
      query={query}
      title={
        mode === "add"
          ? t("addTitle", { count: selectedCount })
          : t("moveTitle", { count: selectedCount })
      }
    />
  );
}

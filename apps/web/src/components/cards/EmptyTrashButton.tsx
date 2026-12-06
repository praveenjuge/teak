import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { useState } from "react";
import { toast } from "sonner";
import { Trash } from "vadivam-react";
import { useLibraryCommand } from "@/components/providers/LibraryCommandsProvider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { appMutation } from "@/lib/appQueries";
import { isRateLimitError } from "@/lib/cardErrors";
import { cardQueries } from "@/lib/queries/cards";

interface EmptyTrashControlProps {
  count: number | undefined;
  more?: boolean;
  onEmpty: () => void;
}

export function EmptyTrashControl({
  count,
  more = false,
  onEmpty,
}: EmptyTrashControlProps) {
  const t = useTranslations("cards.emptyTrash");
  const tScreen = useTranslations("screens.cards");
  const [open, setOpen] = useState(false);
  const canEmpty = (count ?? 0) > 0;
  useLibraryCommand("emptyTrash", () => {
    if (canEmpty) {
      setOpen(true);
    } else {
      toast(tScreen("emptyTrash"));
    }
    return true;
  });

  const shown = count ?? 0;
  return (
    <>
      <Button
        className="shrink-0 text-muted-foreground"
        disabled={!canEmpty}
        onClick={() => setOpen(true)}
        size="sm"
        title={t("button")}
        type="button"
        variant="ghost"
      >
        <Trash />
        <span className="max-sm:sr-only">{t("button")}</span>
      </Button>
      <ConfirmDialog
        confirmLabel={t("confirm")}
        description={
          more
            ? t("descriptionAtLeast", { count: shown })
            : t("description", { count: shown })
        }
        onConfirm={onEmpty}
        onOpenChange={setOpen}
        open={open && canEmpty}
        title={t("title")}
      />
    </>
  );
}

export function EmptyTrashButton() {
  const t = useTranslations("cards.emptyTrash");
  const trash = useQuery(cardQueries.trashCount({})).data;
  const emptyTrash = useMutation(appMutation(api.cards.emptyTrash)).mutateAsync;

  const empty = async () => {
    try {
      const { count, more } = await emptyTrash({});
      toast.success(more ? t("emptyingAll") : t("emptying", { count }));
    } catch (error) {
      toast.error(isRateLimitError(error) ? t("rateLimited") : t("failed"));
    }
  };

  return (
    <EmptyTrashControl
      count={trash?.count}
      more={trash?.more}
      onEmpty={() => {
        void empty();
      }}
    />
  );
}

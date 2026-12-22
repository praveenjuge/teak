import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useState } from "react";
import { Trash } from "vadivam";
import { ConfirmDialog } from "@/components/lazyDialogs";
import { useLibraryCommand } from "@/components/providers/LibraryCommandsProvider";
import { Button } from "@/components/ui/button";
import { IconSvg } from "@/components/ui/IconSvg";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation, useQuery } from "@/lib/appStore";
import { isRateLimitError } from "@/lib/cardErrors";
import { cardQueries } from "@/lib/queries/cards";
import { fire } from "@/lib/scoped";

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
        className="text-muted-foreground shrink-0"
        disabled={!canEmpty}
        onClick={() => setOpen(true)}
        size="sm"
        title={t("button")}
        type="button"
        variant="ghost"
      >
        <IconSvg icon={Trash} />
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
  const emptyTrash = useMutation(v1Mutation("emptyTrash")).run;

  const empty = () =>
    emptyTrash({}).pipe(
      Effect.match({
        onFailure: (error) =>
          toast.error(isRateLimitError(error) ? t("rateLimited") : t("failed")),
        onSuccess: ({ count, more }) =>
          toast.success(more ? t("emptyingAll") : t("emptying", { count })),
      })
    );

  return (
    <EmptyTrashControl
      count={trash?.count}
      more={trash?.more}
      onEmpty={() => fire(empty())}
    />
  );
}

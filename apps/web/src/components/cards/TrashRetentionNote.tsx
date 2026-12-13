import { useTranslations } from "@teak/i18n/react";
import { TRASH_RETENTION_MS } from "@teak/shared/constants";

const DAY_MS = 24 * 60 * 60 * 1000;

export const TRASH_RETENTION_DAYS = Math.round(TRASH_RETENTION_MS / DAY_MS);

export function TrashRetentionNote() {
  const t = useTranslations("cards.trash");
  return (
    <p className="text-muted-foreground mb-4 text-sm">
      {t("retention", { days: TRASH_RETENTION_DAYS })}
    </p>
  );
}

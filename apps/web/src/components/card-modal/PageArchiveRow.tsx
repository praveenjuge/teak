import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import {
  type PageArchiveFailureReason,
  toPageArchiveFailureReason,
} from "@teak/shared/pageArchive";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import type { ReactNode } from "react";
import { Info } from "vadivam-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { type ClientCard, processingStage } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";

export type PageArchiveRowState =
  | { bytes: number; kind: "saved"; textOnly: boolean }
  | { kind: "saving" }
  | { kind: "failed"; reason: PageArchiveFailureReason };

const SAVING = new Set(["pending", "in_progress"]);

export const pageArchiveRowState = (
  card: Pick<ClientCard, "archive" | "processingStatus" | "type">
): PageArchiveRowState | null => {
  if (card.type !== "link") {
    return null;
  }
  if (card.archive) {
    return {
      bytes: card.archive.bytes,
      kind: "saved",
      textOnly: card.archive.kind === "text_only",
    };
  }
  const stage = processingStage(card, "archive");
  if (stage?.status === "failed") {
    return {
      kind: "failed",
      reason: toPageArchiveFailureReason(
        typeof stage.error === "string" ? stage.error : undefined
      ),
    };
  }
  return stage?.status && SAVING.has(stage.status) ? { kind: "saving" } : null;
};

const FAILURE_MESSAGES = {
  archive_error: "archiveFailedUnreachable",
  blocked_url: "archiveFailedBlocked",
  http_error: "archiveFailedSiteError",
  not_html: "archiveFailedNotPage",
  page_gone: "archiveFailedGone",
  site_refused: "archiveFailedRefused",
  too_large: "archiveFailedTooLarge",
  unreachable: "archiveFailedUnreachable",
} as const satisfies Record<PageArchiveFailureReason, string>;

export function PageArchiveRow({ card }: { card: ClientCard }) {
  const t = useTranslations("cardModal.details");
  const locale = useIntlLocale(US_ENGLISH_LOCALE);
  const state = pageArchiveRowState(card);
  if (!state) {
    return null;
  }
  let value: ReactNode;
  if (state.kind === "saved") {
    value = state.textOnly
      ? t("archiveTextOnly")
      : formatBytes(state.bytes, locale);
  } else if (state.kind === "saving") {
    value = (
      <span className="text-muted-foreground inline-flex items-center gap-2">
        <Skeleton aria-hidden="true" className="h-3 w-12" />
        {t("archiveSaving")}
      </span>
    );
  } else {
    const reason = t(FAILURE_MESSAGES[state.reason]);
    value = (
      <span className="text-muted-foreground inline-flex items-center gap-1">
        {t("archiveFailed")}
        <TooltipProvider delay={300}>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  aria-label={reason}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex size-5 shrink-0 items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:outline-none [&_svg]:size-3.5"
                  type="button"
                >
                  <Info aria-hidden="true" />
                </button>
              }
            />
            <TooltipContent className="max-w-64" side="left">
              {reason}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </span>
    );
  }
  return (
    <div className="flex min-h-7 items-center justify-between gap-4">
      <dt className="text-muted-foreground shrink-0">{t("archive")}</dt>
      <dd className="min-w-0 truncate text-right whitespace-nowrap">{value}</dd>
    </div>
  );
}

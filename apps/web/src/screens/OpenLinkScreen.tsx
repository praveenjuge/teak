import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import type { V1Result } from "@teak/shared/publicApiOperations";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppLink } from "@/components/AppLink";
import { SiteFavicon } from "@/components/media";
import {
  type ArchivedCopy,
  ArchivedCopyView,
} from "@/components/open-link/ArchivedCopyView";
import { buttonVariants } from "@/components/ui/button";
import { Wordmark } from "@/components/Wordmark";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { v1Mutation } from "@/lib/appQueries";
import { cardQueries } from "@/lib/queries/cards";
import { cn } from "@/lib/utils";

/** A redirect quicker than this shows nothing at all. */
export const OPEN_LINK_FADE_IN_MS = 120;
/** After this, "Open the original now" appears. */
export const OPEN_LINK_SLOW_MS = 1500;
/** After this, the original opens whatever the check says. */
export const OPEN_LINK_LIMIT_MS = 4000;

type LinkOpenTarget = V1Result<"checkCardLink">;

type Phase =
  | { kind: "checking" }
  | { kind: "unavailable" }
  | { copy: ArchivedCopy; kind: "archive" };

const reportCheck = (target: LinkOpenTarget) => {
  if (target.target === "unavailable" || !target.outcome) {
    return;
  }
  captureEvent("dead_link_checked", {
    outcome: target.outcome,
    ...(target.reason ? { reason: target.reason } : {}),
  });
  if (target.target === "archive") {
    captureEvent("archived_copy_opened", { surface: "open_page" });
  }
};

function CheckingLink({
  host,
  onOpenOriginal,
  original,
  slow,
  visible,
}: {
  host?: string;
  onOpenOriginal: () => void;
  original?: string;
  slow: boolean;
  visible: boolean;
}) {
  const t = useTranslations("screens.openLink");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <div
        aria-live="polite"
        className={cn(
          "flex max-w-full flex-col items-center gap-3 text-center transition-opacity duration-150 ease-out",
          visible && host ? "opacity-100" : "opacity-0"
        )}
      >
        {host ? (
          <p className="flex min-w-0 max-w-[80vw] items-center gap-2 text-muted-foreground text-sm">
            <SiteFavicon className="size-4" hostname={host} />
            <span className="truncate">{t("checking", { host })}</span>
          </p>
        ) : null}
        {slow && original ? (
          <a
            className="text-sm underline-offset-4 hover:underline"
            href={original}
            onClick={(event) => {
              event.preventDefault();
              onOpenOriginal();
            }}
            rel="noopener noreferrer"
          >
            {t("openOriginalNow")}
          </a>
        ) : null}
      </div>
    </main>
  );
}

function UnavailableCard() {
  const t = useTranslations("screens.openLink");
  useDocumentTitle(t("unavailableTabTitle"));
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <div className="flex max-w-xs flex-col items-center gap-6 text-center">
        <Wordmark className="h-6 w-auto text-foreground" variant="current" />
        <div className="space-y-2">
          <h1 className="font-semibold text-foreground text-lg">
            {t("unavailable")}
          </h1>
          <p className="text-balance text-base text-muted-foreground">
            {t("unavailableBody")}
          </p>
        </div>
        <AppLink
          className={buttonVariants({ className: "min-w-32", size: "lg" })}
          href="/"
        >
          {t("backToTeak")}
        </AppLink>
      </div>
    </main>
  );
}

export function OpenLinkScreen({ cardId }: { cardId: string }) {
  const t = useTranslations("screens.openLink");
  // A check changes nothing on screen and may be slow: it runs at once.
  const checkLink = useMutation(
    v1Mutation("checkCardLink", { ordered: false })
  ).mutateAsync;
  const card = useQuery(cardQueries.byUrlId({ id: cardId })).data;
  const original = sanitizeExternalUrl(card?.url);
  const host = urlHostForDisplay(card?.url);

  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [visible, setVisible] = useState(false);
  const [slow, setSlow] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const leaving = useRef<boolean>(false);
  const started = useRef<boolean>(false);

  const leaveFor = useCallback((url: string) => {
    if (leaving.current) {
      return;
    }
    leaving.current = true;
    window.location.replace(url);
  }, []);

  useEffect(() => {
    const timers = [
      window.setTimeout(() => setVisible(true), OPEN_LINK_FADE_IN_MS),
      window.setTimeout(() => setSlow(true), OPEN_LINK_SLOW_MS),
      window.setTimeout(() => setGaveUp(true), OPEN_LINK_LIMIT_MS),
    ];
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    checkLink({ params: { cardId } }).then(
      (target) => {
        if (leaving.current) {
          return;
        }
        reportCheck(target);
        if (target.target === "unavailable") {
          setPhase({ kind: "unavailable" });
        } else if (target.target === "original") {
          leaveFor(target.url);
        } else {
          setPhase({
            kind: "archive",
            copy: {
              archiveUrl: target.archiveUrl,
              capturedAt: target.capturedAt,
              cardId,
              host:
                target.sourceHost ??
                urlHostForDisplay(target.url) ??
                target.url,
              url: target.url,
            },
          });
        }
      },
      // A check that fails is never shown as dead: open the original.
      () => setGaveUp(true)
    );
  }, [cardId, checkLink, leaveFor]);

  useEffect(() => {
    if (phase.kind !== "checking" || !gaveUp) {
      return;
    }
    if (original) {
      leaveFor(original);
    } else if (card === null) {
      setPhase({ kind: "unavailable" });
    }
  }, [card, gaveUp, leaveFor, original, phase.kind]);

  const archiveTitle =
    phase.kind === "archive"
      ? `${t("archivedCopy")} · ${phase.copy.host}`
      : null;
  useEffect(() => {
    if (archiveTitle) {
      document.title = archiveTitle;
    }
  }, [archiveTitle]);

  if (phase.kind === "unavailable") {
    return <UnavailableCard />;
  }
  if (phase.kind === "archive") {
    return <ArchivedCopyView {...phase.copy} />;
  }
  return (
    <CheckingLink
      host={host}
      onOpenOriginal={() => {
        if (original) {
          leaveFor(original);
        }
      }}
      original={original}
      slow={slow}
      visible={visible}
    />
  );
}

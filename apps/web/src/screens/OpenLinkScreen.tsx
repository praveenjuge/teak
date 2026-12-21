import { useRouter } from "@tanstack/react-router";
import type { V1Result } from "@teak/api/operations";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { getFaviconUrl } from "@/components/media/SiteFavicon";
import {
  type ArchivedCopy,
  ArchivedCopyView,
} from "@/components/open-link/ArchivedCopyView";
import {
  CheckingLink,
  UnavailableCard,
} from "@/components/open-link/OpenLinkViews";
import { EffectView } from "@/components/ui/EffectView";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation, useQuery } from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import { after, useScoped } from "@/lib/scoped";

export const OPEN_LINK_FADE_IN_MS = 120;
export const OPEN_LINK_SLOW_MS = 1500;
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

export function OpenLinkScreen({ cardId }: { cardId: string }) {
  const t = useTranslations("screens.openLink");
  const router = useRouter();
  const checkLink = useMutation(
    v1Mutation("checkCardLink", { ordered: false })
  ).run;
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

  useScoped(
    () =>
      Effect.all([
        after(OPEN_LINK_FADE_IN_MS, () => setVisible(true)),
        after(OPEN_LINK_SLOW_MS, () => setSlow(true)),
        after(OPEN_LINK_LIMIT_MS, () => setGaveUp(true)),
      ]),
    []
  );

  useScoped(() => {
    if (started.current) {
      return Effect.void;
    }
    started.current = true;
    const follow = (target: Effect.Success<ReturnType<typeof checkLink>>) => {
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
              target.sourceHost ?? urlHostForDisplay(target.url) ?? target.url,
            url: target.url,
          },
        });
      }
    };
    return checkLink({ params: { cardId } }).pipe(
      Effect.matchEffect({
        onSuccess: (target) => Effect.sync(() => follow(target)),
        // A check that fails is never shown as dead: open the original.
        onFailure: () => Effect.sync(() => setGaveUp(true)),
      }),
      Effect.forkDetach
    );
  }, [cardId, checkLink, leaveFor]);

  useScoped(
    () =>
      Effect.sync(() => {
        if (phase.kind !== "checking" || !gaveUp) {
          return;
        }
        if (original) {
          leaveFor(original);
        } else if (card === null) {
          setPhase({ kind: "unavailable" });
        }
      }),
    [card, gaveUp, leaveFor, original, phase.kind]
  );

  const archiveTitle =
    phase.kind === "archive"
      ? `${t("archivedCopy")} · ${phase.copy.host}`
      : null;
  useScoped(
    () =>
      Effect.sync(() => {
        if (archiveTitle) {
          document.title = archiveTitle;
        }
      }),
    [archiveTitle]
  );

  useDocumentTitle(
    phase.kind === "unavailable" ? t("unavailableTabTitle") : null
  );
  if (phase.kind === "unavailable") {
    return (
      <EffectView
        component={UnavailableCard}
        key="unavailable"
        onEmit={(event) => {
          if (event._tag === "Preload") {
            router.preloadRoute({ to: "/" });
          } else {
            router.navigate({ to: "/" });
          }
        }}
        props={{
          title: t("unavailable"),
          body: t("unavailableBody"),
          back: t("backToTeak"),
        }}
      />
    );
  }
  if (phase.kind === "archive") {
    return <ArchivedCopyView {...phase.copy} />;
  }
  return (
    <EffectView
      component={CheckingLink}
      onEmit={() => {
        if (original) {
          leaveFor(original);
        }
      }}
      props={{
        checking: host ? t("checking", { host }) : null,
        icon: getFaviconUrl(host) ?? null,
        original: slow && original ? original : null,
        openOriginal: t("openOriginalNow"),
        visible,
      }}
    />
  );
}

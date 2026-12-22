import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import type { RefObject } from "react";
import { useRef } from "react";
import type { ReaderHighlightControls } from "@/components/card-previews/ArticleReader";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { fire, useScoped } from "@/lib/scoped";
import { type CardActionId, cardActionAvailable } from "../../lib/cardActions";
import { cardCopyKind, cardCopyText } from "../../lib/cardCopy";
import type { RunnableCardActionId } from "../../lib/cardRunner";
import { isFileCardType } from "../../lib/cardTypes";
import { copyText } from "../../lib/clipboard";
import type { useStageView } from "./CardStage";
import type { CardControl, Controls } from "./cardControls";
import { cardModalKeyAction, focusPanelField } from "./cardModalKeys";
import type { useCardSteps } from "./useCardSteps";

export interface SavePdfControl {
  isSaving: boolean;
  save: () => void;
}

function pdfState(savePdf: SavePdfControl | undefined): Controls["pdf"] {
  if (!savePdf) {
    return null;
  }
  return savePdf.isSaving ? "saving" : "ready";
}

interface CardCommandsOptions {
  askToDelete: () => void;
  card: ClientCard | null | undefined;
  cardId?: string | null;
  close: () => void;
  closeAfterAction: (options?: { keepsCard?: boolean }) => Promise<void>;
  contentRef: RefObject<HTMLElement | null>;
  copyImage?: () => void;
  downloadFile: () => void;
  getCurrentValue: GetCurrentValue;
  isDownloading?: boolean;
  isMobile: boolean;
  isReprocessing?: boolean;
  onMoreLikeThis?: (cardId: string) => void;
  onReprocess?: () => void;
  openFolders: () => void;
  openLink: () => void;
  readerControls: RefObject<ReaderHighlightControls | null>;
  runAction: (action: RunnableCardActionId) => Effect.Effect<boolean>;
  savePdf?: SavePdfControl;
  stage: Pick<ReturnType<typeof useStageView>, "available" | "toggle" | "view">;
  step: ReturnType<typeof useCardSteps>;
}

export function useCardCommands({
  askToDelete,
  card,
  cardId,
  close,
  closeAfterAction,
  contentRef,
  copyImage,
  downloadFile,
  getCurrentValue,
  isDownloading,
  isMobile,
  isReprocessing,
  onMoreLikeThis,
  onReprocess,
  openFolders,
  openLink,
  readerControls,
  runAction,
  savePdf,
  stage,
  step,
}: CardCommandsOptions) {
  const t = useTranslations("cardModal");

  const isDeleted = Boolean(card?.isDeleted);
  const can = (action: CardActionId) =>
    Boolean(card && cardActionAvailable(action, card));
  const openCardRef = useRef(cardId);
  useScoped(() =>
    Effect.sync(() => {
      openCardRef.current = cardId;
    })
  );
  const act = (action: RunnableCardActionId) => {
    if (!can(action)) {
      return;
    }
    const actedOn = cardId;
    const done = runAction(action);
    if (action === "archive") {
      fire(done);
      void closeAfterAction({ keepsCard: true });
      return;
    }
    if (
      action === "moveToTrash" ||
      action === "restore" ||
      action === "deleteForever"
    ) {
      fire(
        Effect.tap(done, (happened) =>
          Effect.sync(() => {
            if (happened && openCardRef.current === actedOn) {
              void closeAfterAction();
            }
          })
        )
      );
      return;
    }
    fire(done);
  };
  const canDownload = Boolean(card?.fileName && isFileCardType(card.type));
  const copyKind = card ? cardCopyKind(card) : null;
  const copyableText =
    card && copyKind !== "image"
      ? cardCopyText(card, getCurrentValue("content"))
      : "";
  const canCopy =
    copyKind === "image" ? Boolean(copyImage) : copyableText !== "";
  const primaryAction = () => {
    if (card?.url && !isDeleted) {
      openLink();
    } else if (canDownload && !isDownloading) {
      downloadFile();
    }
  };

  const copyFailed = t("toasts.copyFailed");
  const copyCard = () => {
    if (!canCopy) {
      return;
    }
    if (copyKind === "image") {
      copyImage?.();
      return;
    }
    fire(
      copyText(copyableText, {
        copied:
          copyKind === "link" ? t("toasts.copiedLink") : t("toasts.copiedText"),
        failed: copyFailed,
      })
    );
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      !card ||
      !contentRef.current?.contains(event.target as Node)
    ) {
      return;
    }
    const action = cardModalKeyAction({
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      isComposing: event.isComposing,
      key: event.key,
      metaKey: event.metaKey,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      target: event.target,
    });
    if (!action) {
      return;
    }
    event.preventDefault();
    switch (action) {
      case "previous":
        step(-1, { repeat: event.repeat });
        break;
      case "next":
        step(1, { repeat: event.repeat });
        break;
      case "addTags":
        if (can("addTags")) {
          focusPanelField(contentRef.current, "tags");
        }
        break;
      case "select":
        break;
      case "favorite":
      case "pin":
      case "archive":
      case "moveToTrash":
      case "restore":
      case "deleteForever":
      case "done":
        act(action);
        break;
      case "focusNotes":
        if (!isDeleted) {
          focusPanelField(contentRef.current, "notes");
        }
        break;
      case "open":
        primaryAction();
        break;
      case "copy":
        copyCard();
        break;
      case "toggleReader":
        if (stage.available) {
          stage.toggle();
        }
        break;
      case "highlight":
        if (stage.view === "read") {
          readerControls.current?.highlightSelection();
        }
        break;
      default:
        break;
    }
  };

  const controls: Controls = {
    canCopy,
    canDownload,
    canFindSimilar: Boolean(onMoreLikeThis),
    downloading: Boolean(isDownloading),
    mobile: isMobile,
    pdf: pdfState(savePdf),
    refreshing: Boolean(isReprocessing),
  };

  const press = (control: CardControl) => {
    switch (control) {
      case "close":
        close();
        break;
      case "copy":
        copyCard();
        break;
      case "deleteForever":
        askToDelete();
        break;
      case "download":
        downloadFile();
        break;
      case "folder":
        openFolders();
        break;
      case "next":
        step(1);
        break;
      case "open":
        openLink();
        break;
      case "pdf":
        savePdf?.save();
        break;
      case "previous":
        step(-1);
        break;
      case "refresh":
        onReprocess?.();
        break;
      case "similar":
        if (card) {
          onMoreLikeThis?.(card.id);
        }
        break;
      default:
        act(control);
        break;
    }
  };

  return { act, controls, handleKeyDown, press };
}

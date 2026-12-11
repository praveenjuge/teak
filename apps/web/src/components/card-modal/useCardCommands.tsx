import { useTranslations } from "@teak/i18n/react";
import { doneActionLabel } from "@teak/shared/linkCategories";
import { Effect } from "effect";
import type { KeyboardEvent, ReactElement, RefObject } from "react";
import { useRef } from "react";
import { Circle, CircleCheck, Copy, FolderPlus, Heart } from "vadivam-react";
import type { ReaderHighlightControls } from "@/components/card-previews/ArticleHighlights";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { fire, useScoped } from "@/lib/scoped";
import type { RunnableCardActionId } from "../../hooks/useCardActions";
import { useRunAfterClose } from "../../hooks/useRunAfterClose";
import {
  type CardActionId,
  cardActionAvailable,
  cardActionKeyName,
  cardActionLabel,
} from "../../lib/cardActions";
import { cardCopyKind, cardCopyText } from "../../lib/cardCopy";
import { isFileCardType } from "../../lib/cardTypes";
import { copyText } from "../../lib/clipboard";
import { cn } from "../../lib/utils";
import { CardActionsMenu } from "./CardActionsMenu";
import type { SavePdfControl } from "./CardMetadataPanel";
import type { PrimaryAction, SidebarAction } from "./CardModalActions";
import type { useStageView } from "./CardStage";
import { cardModalKeyAction } from "./cardModalKeys";
import type { useCardSteps } from "./useCardSteps";

interface CardCommandsOptions {
  card: ClientCard | null | undefined;
  cardId?: string | null;
  /** Saves what's unsaved, then closes the card. */
  closeAfterAction: (options?: { keepsCard?: boolean }) => Promise<void>;
  contentRef: RefObject<HTMLDivElement | null>;
  copyImage?: () => void;
  downloadFile: () => void;
  getCurrentValue: GetCurrentValue;
  isDownloading?: boolean;
  isMobile: boolean;
  isReprocessing?: boolean;
  notesRef: RefObject<HTMLTextAreaElement | null>;
  onMoreLikeThis?: (cardId: string) => void;
  onReprocess?: () => void;
  openFolders: () => void;
  openLink: () => void;
  readerControls: RefObject<ReaderHighlightControls | null>;
  runAction: (action: RunnableCardActionId) => Effect.Effect<boolean>;
  savePdf?: SavePdfControl;
  stage: Pick<ReturnType<typeof useStageView>, "available" | "toggle" | "view">;
  step: ReturnType<typeof useCardSteps>;
  tagInputRef: RefObject<HTMLInputElement | null>;
}

/**
 * What the open card can do, and the ways to do it: its keys, its sidebar
 * cells, its main button and its "More actions" menu all run the same
 * commands.
 */
export function useCardCommands({
  card,
  cardId,
  closeAfterAction,
  contentRef,
  copyImage,
  downloadFile,
  getCurrentValue,
  isDownloading,
  isMobile,
  isReprocessing,
  notesRef,
  onMoreLikeThis,
  onReprocess,
  openFolders,
  openLink,
  readerControls,
  runAction,
  savePdf,
  stage,
  step,
  tagInputRef,
}: CardCommandsOptions) {
  const t = useTranslations("cardModal");
  const tc = useTranslations("common");
  const tMenu = useTranslations("cards.menu");

  const isDeleted = Boolean(card?.isDeleted);
  const can = (action: CardActionId) =>
    Boolean(card && cardActionAvailable(action, card));
  const openCardRef = useRef(cardId);
  useScoped(() =>
    Effect.sync(() => {
      openCardRef.current = cardId;
    })
  );
  // Archive closes at once: the card stays in the library. Trash, Restore and
  // Delete forever close once they have happened, if the card is still open.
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
  // What C and "Copy" copy: the same as the card in a grid (cardCopyKind),
  // with a note's text as it is being edited.
  const copyKind = card ? cardCopyKind(card) : null;
  const copyableText =
    card && copyKind !== "image"
      ? cardCopyText(card, getCurrentValue("content"))
      : "";
  const canCopy =
    copyKind === "image" ? Boolean(copyImage) : copyableText !== "";
  const canToggleDone = can("done");
  const isDone = Boolean(card?.completedAt);
  const doneVerb = doneActionLabel(card?.linkCategory);

  const toggleFavorite = () => act("favorite");
  const toggleDone = () => act("done");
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

  const focusPanelField = (field: "notes" | "tags") => {
    (field === "notes" ? notesRef : tagInputRef).current?.focus();
  };

  // Add to folder opens once the menu has closed. Opened at once, the
  // closing menu took focus back from it and then unmounted, leaving focus
  // on the page, so every card key went dead after the dialog closed.
  const { finalFocus: menuFinalFocus, runAfterClose } = useRunAfterClose();
  const openFoldersFromMenu = () =>
    runAfterClose(() => {
      // The dialog gives focus back to what had it when it opened: the card.
      contentRef.current?.focus();
      openFolders();
    });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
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
      isComposing: event.nativeEvent.isComposing,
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
          focusPanelField("tags");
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
          focusPanelField("notes");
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

  const actionLabel = (action: CardActionId) => {
    const label = card ? cardActionLabel(action, card) : undefined;
    return label ? tMenu(label) : "";
  };
  const favoriteLabel = actionLabel("favorite");
  const copyLabel = actionLabel("copy");

  const primary: PrimaryAction | null = card
    ? { canDownload, card, downloadFile, isDownloading, openLink }
    : null;

  const sidebarActions: SidebarAction[] = [];
  if (card && !isDeleted) {
    sidebarActions.push({
      caption: tMenu("favorite"),
      icon: (
        <Heart
          className={cn(
            card.isFavorited && "fill-destructive text-destructive"
          )}
        />
      ),
      id: "favorite",
      label: favoriteLabel,
      onClick: toggleFavorite,
      pressed: Boolean(card.isFavorited),
      shortcut: [cardActionKeyName("favorite") ?? ""],
    });
    if (canToggleDone) {
      sidebarActions.push({
        // "Done", never "Read": the reader's own toggle is called Read.
        caption: t("done.caption"),
        icon: isDone ? <CircleCheck /> : <Circle />,
        id: "done",
        label: isDone
          ? t("done.marked", { verb: doneVerb })
          : t("done.markAs", { verb: doneVerb }),
        onClick: toggleDone,
        pressed: isDone,
        shortcut: [cardActionKeyName("done") ?? ""],
        tone: "primary",
      });
    }
    if (canCopy) {
      sidebarActions.push({
        caption: tc("copy"),
        icon: <Copy />,
        id: "copy",
        label: copyLabel,
        onClick: copyCard,
        shortcut: [cardActionKeyName("copy") ?? ""],
      });
    }
    sidebarActions.push({
      caption: t("actions.folder"),
      icon: <FolderPlus />,
      id: "folder",
      label: t("menu.addToFolder"),
      onClick: openFolders,
    });
  }

  const renderMenu = (trigger: ReactElement) =>
    card ? (
      <CardActionsMenu
        canCopy={canCopy}
        canDownload={canDownload}
        card={card}
        finalFocus={menuFinalFocus}
        isDownloading={isDownloading}
        isMobile={isMobile}
        isReprocessing={isReprocessing}
        onAction={act}
        onCopy={copyCard}
        onDownload={downloadFile}
        onMoreLikeThis={onMoreLikeThis}
        onOpenFolders={openFoldersFromMenu}
        onReprocess={onReprocess}
        savePdf={savePdf}
        trigger={trigger}
      />
    ) : null;

  return {
    act,
    favoriteLabel,
    handleKeyDown,
    primary,
    renderMenu,
    sidebarActions,
    toggleFavorite,
  };
}

import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  HighlightJump,
  ReaderHighlightControls,
} from "@/components/card-previews/ArticleReader";
import { EffectView } from "@/components/ui/EffectView";
import { toast } from "@/components/ui/toast";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { after, fire, listen, resource, useScoped } from "@/lib/scoped";
import type { CardSaveState } from "../../hooks/useCardModal";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { LinkThumbnailControl } from "../../hooks/useLinkThumbnail";
import { useRetainedWhileClosing } from "../../hooks/useRetainedWhileClosing";
import { useDialogReturnFocus } from "../../hooks/useReturnFocus";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import type { RunnableCardActionId } from "../../lib/cardRunner";
import { imageFromClipboard, isTextEntryTarget } from "../../lib/linkThumbnail";
import { cn } from "../../lib/utils";
import {
  CardFoldersDialog,
  ConfirmDialog,
  EditLinkDialog,
} from "../lazyDialogs";
import { useGlobalFileDrop } from "../providers/GlobalFileDropProvider";
import type { CardLinkOptions } from "../text-editor/types";
import { CardDialog, type CardDialogEvent } from "./CardDialog";
import type { CardBacklinks } from "./CardPanel";
import { CardStageMain, useStageView } from "./CardStage";
import { openOriginStyle, useCardModalFrameClass } from "./cardModalFrame";
import { escapeClosesOverTooltip } from "./cardModalKeys";
import { emptiedContentNotice } from "./cardModalText";
import { type SavePdfControl, useCardCommands } from "./useCardCommands";
import { useCardSteps } from "./useCardSteps";
import { EMPTY_CONTENT_TOAST_ID, useLeaveGuard } from "./useLeaveGuard";
import { useSaveStatus } from "./useSaveStatus";

const AUTOSAVE_DELAY_MS = 800;
const NO_HIGHLIGHTS: never[] = [];

interface CardModalProps {
  backlinks?: CardBacklinks;
  card?: ClientCard | null;
  cardId?: string | null;
  cardLinks?: CardLinkOptions;
  copyImage?: () => void;
  downloadFile: () => void;
  getCurrentValue: GetCurrentValue;
  hasUnsavedChanges: boolean;
  highlights?: CardHighlightsControl;
  isDownloading?: boolean;
  isReprocessing?: boolean;
  linkThumbnail?: LinkThumbnailControl;
  onCancel?: () => void;
  onCardTypeClick?: (cardType: string) => void;
  onMoreLikeThis?: (cardId: string) => void;
  onOpenCard?: (cardId: string) => void;
  onReprocess?: () => void;
  onStep?: (direction: 1 | -1) => void;
  onTagClick?: (tag: string) => void;
  open: boolean;
  openLink: () => void;
  openOrigin?: { x: number; y: number };
  returnFocus?: (cardId: string) => boolean;
  runAction: (action: RunnableCardActionId) => Effect.Effect<boolean>;
  saveChanges: (options?: { silent?: boolean }) => Promise<boolean>;
  savePdf?: SavePdfControl;
  saveState: CardSaveState;
  steps?: { next: boolean; previous: boolean };
  updateContent: (value: string) => void;
  updateNotes: (value: string) => void;
  updateTitle: (value: string | undefined) => void;
}

export function CardModal({
  backlinks,
  card: cardProp,
  cardId,
  cardLinks,
  copyImage,
  open,
  openOrigin: openOriginPoint,
  onCancel,
  onCardTypeClick,
  onOpenCard,
  onStep,
  onTagClick,
  onMoreLikeThis,
  hasUnsavedChanges,
  getCurrentValue,
  updateContent,
  updateNotes,
  updateTitle,
  runAction,
  highlights,
  openLink,
  downloadFile,
  saveChanges,
  savePdf,
  saveState,
  steps,
  isDownloading,
  isReprocessing,
  linkThumbnail,
  onReprocess,
  returnFocus,
}: CardModalProps) {
  const t = useTranslations("cardModal");
  const tDialog = useTranslations("cards.deleteForeverDialog");
  const [nested, setNested] = useState<"delete" | "folders" | "link" | null>(
    null
  );
  const dismissNested = (next: boolean) => {
    if (!next) {
      setNested(null);
    }
  };
  const card = useRetainedWhileClosing(cardProp, open);
  const contentRef = useRef<HTMLElement>(null);
  const isMobile = useIsMobile();
  const id = useId();
  const stageId = `${id}-stage`;
  const [stageElement, setStageElement] = useState<HTMLElement | null>(null);
  const placeFocusBack = useDialogReturnFocus(open);

  const saveStatus = useSaveStatus(saveState);
  const stage = useStageView(card, open);
  const frameClass = useCardModalFrameClass(card);
  const readerControls = useRef<ReaderHighlightControls | null>(null);
  const [highlightJump, setHighlightJump] = useState<HighlightJump | null>(
    null
  );
  const readingCard = stage.view === "read" ? card?.id : undefined;
  useScoped(
    () =>
      Effect.sync(() => {
        if (!readingCard) {
          setHighlightJump(null);
        }
      }),
    [readingCard]
  );
  const jumpToHighlight = (highlightId: string) => {
    stage.setView("read");
    setHighlightJump((last) => ({
      id: highlightId,
      seq: (last?.seq ?? 0) + 1,
    }));
  };

  const originRef = useRef<{ open: boolean; value?: string }>({ open: false });
  if (originRef.current.open !== open) {
    originRef.current = {
      open,
      value:
        open && cardId && typeof window !== "undefined"
          ? openOriginStyle(openOriginPoint, {
              height: window.innerHeight,
              width: window.innerWidth,
            })
          : undefined,
    };
  }
  const openOrigin = originRef.current.value;

  useScoped(
    () =>
      open && hasUnsavedChanges
        ? after(AUTOSAVE_DELAY_MS, () => {
            void saveChanges({ silent: true });
          })
        : Effect.void,
    [open, hasUnsavedChanges, saveChanges]
  );

  const imageControl =
    card?.type === "link" && !card.isDeleted ? linkThumbnail : undefined;

  const canPasteImage = Boolean(open && imageControl);
  const claimPaste = useGlobalFileDrop()?.claimPaste;
  useScoped(
    () =>
      resource(() => {
        if (!(canPasteImage && linkThumbnail && claimPaste)) {
          return;
        }
        return claimPaste((event) => {
          if (isTextEntryTarget(event.target)) {
            return false;
          }
          const file = imageFromClipboard(event.clipboardData);
          if (!file) {
            return false;
          }
          event.preventDefault();
          linkThumbnail.replace(file, "paste");
          return true;
        });
      }),
    [canPasteImage, claimPaste, linkThumbnail]
  );

  const commit = () => {
    if (hasUnsavedChanges) {
      void saveChanges({ silent: true });
    }
  };

  const discardNotice = emptiedContentNotice(card, getCurrentValue, t);
  const { noteEdit, readyToLeave } = useLeaveGuard({
    cardId,
    discardNotice,
    hasUnsavedChanges,
    saveChanges,
  });
  const editContent = (value: string) => {
    if (card?.isDeleted) {
      return;
    }
    noteEdit();
    updateContent(value);
  };
  const editNotes = (value: string) => {
    noteEdit();
    updateNotes(value);
  };
  const editTitle = (value: string | undefined) => {
    noteEdit();
    updateTitle(value);
  };

  const goTo = (show?: () => void) =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (show && (yield* readyToLeave())) {
          show();
        }
      })
    );
  const handleClose = () => goTo(() => onCancel?.());

  // An open tooltip is a layer above the dialog and takes the first Escape
  // for itself. Window capture runs before every layer's own listener, so
  // here one Escape does what the dialog's own Escape does.
  const escapeRef = useRef(handleClose);
  useScoped(() =>
    Effect.sync(() => {
      escapeRef.current = handleClose;
    })
  );
  useScoped(() => {
    if (!open) {
      return Effect.void;
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        !escapeClosesOverTooltip(contentRef.current)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!readerControls.current?.dismiss()) {
        void escapeRef.current();
      }
    };
    return listen(window, "keydown", onKeyDown, { capture: true });
  }, [open]);

  const closeAfterAction = ({ keepsCard = false } = {}) =>
    Effect.runPromise(
      Effect.gen(function* () {
        if (hasUnsavedChanges) {
          yield* Effect.promise(() => saveChanges({ silent: true }));
        }
        if (keepsCard && discardNotice) {
          toast(discardNotice, { id: EMPTY_CONTENT_TOAST_ID });
        }
        onCancel?.();
      })
    );

  const hasNext = Boolean(onStep && steps?.next);
  const hasPrevious = Boolean(onStep && steps?.previous);
  const step = useCardSteps({
    cardId,
    onStep,
    open,
    readyToLeave,
  });

  const linkHandlers = useStableHandlers({
    openPill: (linkedCardId: string) => {
      void goTo(() => cardLinks?.onOpenCard?.(linkedCardId));
    },
  });
  const guardedCardLinks = useMemo(
    () =>
      cardLinks && {
        ...cardLinks,
        onOpenCard: cardLinks.onOpenCard ? linkHandlers.openPill : undefined,
      },
    [cardLinks, linkHandlers]
  );

  const { act, controls, handleKeyDown, press } = useCardCommands({
    askToDelete: () => setNested("delete"),
    card,
    cardId,
    close: () => void handleClose(),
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
    openFolders: () => setNested("folders"),
    openLink,
    readerControls,
    runAction,
    savePdf,
    stage,
    step,
  });
  const { keyDown } = useStableHandlers({
    keyDown: (event: KeyboardEvent) => {
      if (!nested) {
        handleKeyDown(event);
      }
    },
  });
  useScoped(() => {
    const dialog = stageElement && document.getElementById(id);
    return dialog ? listen(dialog, "keydown", keyDown) : Effect.void;
  }, [stageElement, id, keyDown]);

  const onDialogEvent = (event: CardDialogEvent) => {
    switch (event._tag) {
      case "Ready":
        contentRef.current = document.getElementById(id);
        stage.scrollerRef.current =
          contentRef.current?.querySelector("[data-card-scroller]") ?? null;
        setStageElement(document.getElementById(stageId));
        break;
      case "RequestedClose":
        if (
          event.reason !== "escape-key" ||
          !readerControls.current?.dismiss()
        ) {
          void handleClose();
        }
        break;
      case "Closed":
        contentRef.current = null;
        stage.scrollerRef.current = null;
        setStageElement(null);
        if (!(card && returnFocus?.(card.id))) {
          placeFocusBack();
        }
        break;
      case "Pressed":
        press(event.control);
        break;
      case "ChangedTitle":
        editTitle(event.value ?? undefined);
        break;
      case "ChangedNotes":
        editNotes(event.value);
        break;
      case "LeftTitle":
      case "LeftNotes":
        commit();
        break;
      case "PickedType":
        if (card) {
          onCardTypeClick?.(card.type);
        }
        break;
      case "PickedTag":
        onTagClick?.(event.tag);
        break;
      case "PickedImage":
        imageControl?.replace(event.file, "pick");
        break;
      case "ClickedFolders":
        setNested("folders");
        break;
      case "ClickedEditLink":
        setNested("link");
        break;
      case "ClickedResetImage":
        imageControl?.reset();
        break;
      case "Jumped":
        jumpToHighlight(event.id);
        break;
      case "Removed": {
        const removed = highlights?.highlights?.find(
          (highlight) => highlight.id === event.id
        );
        if (highlights && removed) {
          fire(highlights.remove(removed));
        }
        break;
      }
      case "OpenedBacklink":
        captureEvent("card_backlink_opened");
        void goTo(() => onOpenCard?.(event.id));
        break;
      default:
        break;
    }
  };

  return (
    <>
      <EffectView
        component={CardDialog}
        onEmit={onDialogEvent}
        props={{
          class: cn(
            frameClass,
            openOrigin &&
              "md:data-open:zoom-in-[0.7] md:data-open:duration-200 md:data-open:ease-out"
          ),
          id,
          open,
          origin: openOrigin,
          shown: card
            ? {
                canPickType: Boolean(onCardTypeClick),
                card,
                controls,
                panel: {
                  backlinks: (onOpenCard && backlinks) || null,
                  canEditLink: Boolean(
                    card.type === "link" && card.url && !card.isDeleted
                  ),
                  canJump: stage.available,
                  highlights: highlights?.highlights ?? NO_HIGHLIGHTS,
                  image: imageControl
                    ? {
                        busy: imageControl.isBusy,
                        canReset: Boolean(card.thumbnailOverridden),
                      }
                    : null,
                  notes: getCurrentValue("notes") ?? "",
                  summary: getCurrentValue("aiSummary") ?? null,
                },
                saveStatus,
                steps: { next: hasNext, previous: hasPrevious },
                title: getCurrentValue("metadataTitle") ?? null,
              }
            : null,
          stageId,
        }}
      />
      {card && stageElement
        ? createPortal(
            <CardStageMain
              card={card}
              cardLinks={guardedCardLinks}
              getCurrentValue={getCurrentValue}
              highlightJump={highlightJump}
              highlights={highlights}
              isReprocessing={isReprocessing}
              onReprocess={onReprocess}
              readerControls={readerControls}
              saveChanges={() => {
                void saveChanges();
              }}
              stage={stage}
              thumbnail={linkThumbnail}
              updateContent={editContent}
            />,
            stageElement
          )
        : null}
      <ConfirmDialog
        confirmLabel={tDialog("confirm")}
        description={tDialog("description")}
        onConfirm={() => act("deleteForever")}
        onOpenChange={dismissNested}
        open={nested === "delete"}
        title={tDialog("title")}
      />
      {card ? (
        <CardFoldersDialog
          cardId={card.id}
          folderIds={(card.folderIds ?? []) as string[]}
          onOpenChange={dismissNested}
          open={nested === "folders"}
        />
      ) : null}

      {card?.type === "link" && card.url ? (
        <EditLinkDialog
          card={{ id: card.id, url: card.url }}
          onOpenChange={dismissNested}
          open={nested === "link"}
        />
      ) : null}
    </>
  );
}

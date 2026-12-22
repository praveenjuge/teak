import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ReaderRequest } from "@/components/card-previews/ArticleReader";
import type { Jump } from "@/components/card-previews/readerMarks";
import { EffectView } from "@/components/ui/EffectView";
import { toast } from "@/components/ui/toast";
import type { CardHighlight } from "@/lib/cardHighlights";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { after, listen, resource, useScoped } from "@/lib/scoped";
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
import { claimPaste } from "../providers/fileDropZone";
import type { CardLinkOptions } from "../text-editor/types";
import { CardDialog, type CardDialogEvent } from "./CardDialog";
import type { CardBacklinks } from "./CardPanel";
import { openOriginStyle, useCardModalFrameClass } from "./cardModalFrame";
import { escapeClosesOverTooltip } from "./cardModalKeys";
import { emptiedContentNotice } from "./cardModalText";
import { type SavePdfControl, useCardCommands } from "./useCardCommands";
import { useCardSteps } from "./useCardSteps";
import { EMPTY_CONTENT_TOAST_ID, useLeaveGuard } from "./useLeaveGuard";
import { useSaveStatus } from "./useSaveStatus";
import { useStageView } from "./useStageView";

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
  /** The link's highlights, once they load. */
  highlights?: readonly CardHighlight[];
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
  const [ready, setReady] = useState(false);
  const placeFocusBack = useDialogReturnFocus(open);

  const saveStatus = useSaveStatus(saveState);
  const stage = useStageView(card, open);
  const frameClass = useCardModalFrameClass(card);
  const readerBusy = useRef<boolean>(false);
  const [readerRequest, setReaderRequest] = useState<
    typeof ReaderRequest.Type | null
  >(null);
  const askReader = (kind: (typeof ReaderRequest.Type)["kind"]) =>
    setReaderRequest((last) => ({ kind, seq: (last?.seq ?? 0) + 1 }));
  /** Puts away a selected passage or an open note, if there is one. */
  const dismissInReader = () => {
    const { current: busy } = readerBusy;
    if (busy) {
      askReader("dismiss");
    }
    return busy;
  };
  const [highlightJump, setHighlightJump] = useState<typeof Jump.Type | null>(
    null
  );
  const readingCard = stage.view === "read" ? card?.id : undefined;
  useScoped(
    () =>
      Effect.sync(() => {
        readerBusy.current = false;
        setReaderRequest(null);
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
  useScoped(
    () =>
      resource(() => {
        if (!(canPasteImage && linkThumbnail)) {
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
    [canPasteImage, linkThumbnail]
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
  const dismissRef = useRef(dismissInReader);
  useScoped(() =>
    Effect.sync(() => {
      escapeRef.current = handleClose;
      dismissRef.current = dismissInReader;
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
      if (!dismissRef.current()) {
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
    highlightSelection: () => askReader("highlight"),
    isDownloading,
    isMobile,
    isReprocessing,
    onMoreLikeThis,
    onReprocess,
    openFolders: () => setNested("folders"),
    openLink,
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
    const dialog = ready && document.getElementById(id);
    return dialog ? listen(dialog, "keydown", keyDown) : Effect.void;
  }, [ready, id, keyDown]);

  const onDialogEvent = (event: CardDialogEvent) => {
    switch (event._tag) {
      case "Ready":
        contentRef.current = document.getElementById(id);
        setReady(true);
        break;
      case "RequestedClose":
        if (event.reason !== "escape-key" || !dismissInReader()) {
          void handleClose();
        }
        break;
      case "Closed":
        contentRef.current = null;
        setReady(false);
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
      case "ChangedContent":
        // A key pressed right after an edit must act on the edited card.
        flushSync(() => editContent(event.value));
        break;
      case "Saved":
        void saveChanges();
        break;
      case "OpenedCard":
        guardedCardLinks?.onOpenCard?.(event.id);
        break;
      case "PickedView":
        stage.setView(event.view);
        break;
      case "ReaderBusy":
        readerBusy.current = event.busy;
        break;
      case "Retried":
        onReprocess?.();
        break;
      case "DroppedImage":
        imageControl?.replace(event.file, "drop");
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
                  highlights: highlights ?? NO_HIGHLIGHTS,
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
                stage: {
                  canReplaceImage: Boolean(imageControl),
                  canRetry: Boolean(onReprocess && !card.isDeleted),
                  card,
                  cardLinks: guardedCardLinks,
                  content: getCurrentValue("content") ?? "",
                  highlights:
                    card.type === "link" && !card.isDeleted
                      ? (highlights ?? NO_HIGHLIGHTS)
                      : null,
                  jump: highlightJump,
                  request: readerRequest,
                  retrying: Boolean(isReprocessing),
                  uploadingPreviewUrl:
                    imageControl?.uploadingPreviewUrl ?? null,
                  view: stage.view,
                },
                steps: { next: hasNext, previous: hasPrevious },
                title: getCurrentValue("metadataTitle") ?? null,
              }
            : null,
        }}
      />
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

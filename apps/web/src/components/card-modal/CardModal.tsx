import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import type { CardType } from "@teak/shared/constants";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { X } from "vadivam-react";
import type {
  HighlightJump,
  ReaderHighlightControls,
} from "@/components/card-previews/ArticleHighlights";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { CardHighlightsControl } from "@/hooks/useCardHighlights";
import type { PaletteColorsControl } from "@/hooks/usePaletteColors";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import { after, fire, listen, resource, useScoped } from "@/lib/scoped";
import type { RunnableCardActionId } from "../../hooks/useCardActions";
import type { CardSaveState } from "../../hooks/useCardModal";
import { useIsMobile } from "../../hooks/useIsMobile";
import type { LinkThumbnailControl } from "../../hooks/useLinkThumbnail";
import { useRetainedWhileClosing } from "../../hooks/useRetainedWhileClosing";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import { cardTypeIcon, hasEditableText } from "../../lib/cardTypes";
import { CARD_DIALOG_ATTRIBUTE } from "../../lib/keyboardShortcuts";
import {
  firstFile,
  imageFromClipboard,
  isTextEntryTarget,
  LINK_THUMBNAIL_ACCEPT,
} from "../../lib/linkThumbnail";
import { cn } from "../../lib/utils";
import { cardTypeLabel } from "../cards/cardTypeLabel";
import { EditLinkDialog } from "../cards/EditLinkDialog";
import { CardFoldersDialog } from "../folders/CardFoldersDialog";
import { useGlobalFileDrop } from "../providers/GlobalFileDropProvider";
import type { CardLinkOptions } from "../text-editor/types";
import { ConfirmDialog } from "../ui/confirm-dialog";
import {
  type CardBacklinks,
  CardMetadataPanel,
  type CardTagsControl,
  type SavePdfControl,
} from "./CardMetadataPanel";
import {
  GutterNavButton,
  MobileCardActionBar,
  PinnedCardActions,
  SidebarActionCells,
  TrashActions,
} from "./CardModalActions";
import { CardModalSkeleton } from "./CardModalSkeleton";
import { SidebarTitle, useScrolledPast } from "./CardSidebarHeader";
import { CardStageMain, useStageView } from "./CardStage";
import { formatAddedDate, getCardHeading } from "./cardHeading";
import {
  CARD_MODAL_OVERLAY_CLASS,
  CARD_MODAL_SURFACE_CLASS,
  GUTTER_CLOSE_STYLE,
  openOriginStyle,
  useCardModalFrameClass,
} from "./cardModalFrame";
import { escapeClosesOverTooltip } from "./cardModalKeys";
import { emptiedContentNotice, saveStateLabel } from "./cardModalText";
import { HeaderIconButton } from "./HeaderIconButton";
import { useCardCommands } from "./useCardCommands";
import { useCardSteps } from "./useCardSteps";
import { EMPTY_CONTENT_TOAST_ID, useLeaveGuard } from "./useLeaveGuard";
import { useSaveStatus } from "./useSaveStatus";

const AUTOSAVE_DELAY_MS = 800;

interface CardModalProps {
  backlinks?: CardBacklinks;
  card?: ClientCard | null;
  cardId?: string | null;
  cardLinks?: CardLinkOptions;
  /** Copies an image card's picture, as the card's menu in a grid does. */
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
  /** Moves to the next (1) or previous (-1) card from the last one shown. */
  onStep?: (direction: 1 | -1) => void;
  onTagClick?: (tag: string) => void;
  open: boolean;
  openLink: () => void;
  /** Where the card was on screen when a click opened it. */
  openOrigin?: { x: number; y: number };
  paletteColors?: PaletteColorsControl;
  returnFocus?: (cardId: string) => boolean;
  /** Runs a card action; true once it has happened. */
  runAction: (action: RunnableCardActionId) => Effect.Effect<boolean>;
  saveChanges: (options?: { silent?: boolean }) => Promise<boolean>;
  savePdf?: SavePdfControl;
  saveState: CardSaveState;
  /** Whether the card on screen has a card after it and before it. */
  steps?: { next: boolean; previous: boolean };
  tags: Omit<CardTagsControl, "inputRef">;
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
  paletteColors,
  downloadFile,
  saveChanges,
  savePdf,
  saveState,
  steps,
  tags,
  isDownloading,
  isReprocessing,
  linkThumbnail,
  onReprocess,
  returnFocus,
}: CardModalProps) {
  const t = useTranslations("cardModal");
  const tc = useTranslations("common");
  const tHeading = useTranslations("cardModal.heading");
  const types = useTranslations("cards.types");
  const tLinkTitle = useTranslations("lib.linkTitle");
  const tDialog = useTranslations("cards.deleteForeverDialog");
  const tDetails = useTranslations("cardModal.details");
  const dateLocale = useIntlLocale(US_ENGLISH_LOCALE);
  const [isPermanentDeleteConfirmOpen, setIsPermanentDeleteConfirmOpen] =
    useState(false);
  const [isFoldersOpen, setIsFoldersOpen] = useState(false);
  const [isEditLinkOpen, setIsEditLinkOpen] = useState(false);
  const card = useRetainedWhileClosing(cardProp, open);
  const contentRef = useRef<HTMLDivElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const asideRef = useRef<HTMLElement>(null);
  const [actionsElement, setActionsElement] = useState<HTMLDivElement | null>(
    null
  );
  const actionsScrolledPast = useScrolledPast(asideRef, actionsElement);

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

  // The pinned bar leaves as the actions scroll back in. A control in it
  // that had focus goes with it, so focus returns to the card, keeping its
  // keys alive.
  useScoped(
    () =>
      Effect.sync(() => {
        if (!actionsScrolledPast && document.activeElement === document.body) {
          contentRef.current?.focus({ preventScroll: true });
        }
      }),
    [actionsScrolledPast]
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

  // A pill or a Linked from row opens its card through goTo, so unsaved
  // edits save first, as they do before each step.
  const linkHandlers = useStableHandlers({
    openBacklink: (linkedCardId: string) => {
      void goTo(() => onOpenCard?.(linkedCardId));
    },
    openPill: (linkedCardId: string) => {
      void goTo(() => cardLinks?.onOpenCard?.(linkedCardId));
    },
  });
  const openLinkedCard = onOpenCard ? linkHandlers.openBacklink : undefined;
  const guardedCardLinks = useMemo(
    () =>
      cardLinks && {
        ...cardLinks,
        onOpenCard: cardLinks.onOpenCard ? linkHandlers.openPill : undefined,
      },
    [cardLinks, linkHandlers]
  );

  const isDeleted = Boolean(card?.isDeleted);
  const {
    act,
    favoriteLabel,
    handleKeyDown,
    primary,
    renderMenu,
    sidebarActions,
    toggleFavorite,
  } = useCardCommands({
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
    openFolders: () => setIsFoldersOpen(true),
    openLink,
    readerControls,
    runAction,
    savePdf,
    stage,
    step,
    tagInputRef,
  });
  const heading = card
    ? getCardHeading(card, { link: tLinkTitle, t: tHeading, types })
    : null;
  const hostname =
    card?.type === "link" ? urlHostForDisplay(card.url) : undefined;
  const typeLabel = cardTypeLabel(card?.type, types);
  const TypeIcon = cardTypeIcon(card?.type as CardType | undefined);
  const editedTitle = getCurrentValue("metadataTitle");
  const titleValue =
    card && editedTitle !== card.metadataTitle
      ? (editedTitle ?? "")
      : (heading?.title ?? "");
  const showTitle = Boolean(
    heading &&
      (heading.editable || heading.title !== typeLabel) &&
      !hasEditableText(card?.type)
  );
  const addedLabel = card
    ? formatAddedDate(card.createdAt, Date.now(), {
        locale: dateLocale,
        t: tHeading,
      })
    : "";
  const saveStatusLabel = saveStatus
    ? saveStateLabel(saveStatus, t, tc)
    : undefined;

  const closeButton = (
    <DialogClose
      render={
        <HeaderIconButton
          className={cn(
            !isMobile &&
              "bg-background/90 text-foreground ring-border/60 hover:bg-background absolute size-9 shadow-md ring-1"
          )}
          label={tc("close")}
          shortcut={["Esc"]}
          style={isMobile ? undefined : GUTTER_CLOSE_STYLE}
        >
          <X />
        </HeaderIconButton>
      }
    />
  );

  const sidebarTitle =
    card && heading ? (
      <SidebarTitle
        added={addedLabel}
        editable={heading.editable && !isDeleted}
        hostname={hostname}
        label={t("header.titleLabel")}
        onCommit={commit}
        onTitleChange={editTitle}
        onTypeClick={
          onCardTypeClick ? () => onCardTypeClick(card.type) : undefined
        }
        placeholder={t("header.titlePlaceholder")}
        saveStatus={
          !isMobile && saveStatusLabel
            ? { error: saveStatus === "error", label: saveStatusLabel }
            : null
        }
        showTitle={showTitle}
        title={heading.title}
        titleValue={titleValue}
        typeIcon={<TypeIcon aria-hidden="true" />}
        typeLabel={typeLabel}
        typeTitle={tDetails("showAllOfType", { type: card.type ?? "card" })}
      />
    ) : null;

  const showsSidebarActions = Boolean(card && !isDeleted && !isMobile);

  return (
    <>
      <Dialog
        onOpenChange={(nextOpen, details) => {
          // Escape first leaves an open highlight note, not the card.
          if (
            details.reason === "escape-key" &&
            readerControls.current?.dismiss()
          ) {
            details.cancel();
            return;
          }
          if (!nextOpen) {
            void handleClose();
          }
        }}
        open={open}
      >
        <DialogContent
          {...{ [CARD_DIALOG_ATTRIBUTE]: "" }}
          className={cn(
            frameClass,
            openOrigin &&
              "md:data-open:zoom-in-[0.7] md:data-open:duration-200 md:data-open:ease-out"
          )}
          // Back to the card in the grid when it's there to take focus.
          finalFocus={() => !(card && returnFocus?.(card.id))}
          initialFocus={contentRef}
          onKeyDown={handleKeyDown}
          overlayClassName={CARD_MODAL_OVERLAY_CLASS}
          ref={contentRef}
          showCloseButton={false}
          style={openOrigin ? { transformOrigin: openOrigin } : undefined}
        >
          {card && heading ? (
            <>
              {imageControl ? (
                <input
                  accept={LINK_THUMBNAIL_ACCEPT}
                  aria-hidden="true"
                  className="sr-only"
                  data-testid="link-image-input"
                  onChange={(event) => {
                    const file = firstFile(event.target.files);
                    event.target.value = "";
                    if (file) {
                      imageControl.replace(file, "pick");
                    }
                  }}
                  ref={imageInputRef}
                  tabIndex={-1}
                  type="file"
                />
              ) : null}

              <div className={CARD_MODAL_SURFACE_CLASS}>
                {isMobile ? (
                  <header className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
                    <span
                      className={cn(
                        "text-muted-foreground min-w-0 flex-1 truncate text-xs",
                        saveStatus === "error" && "text-destructive"
                      )}
                      role="status"
                    >
                      {saveStatusLabel}
                    </span>
                    {closeButton}
                  </header>
                ) : null}
                {/* A note shows its date in the sidebar's top line, which
                    describes the dialog itself, so it is never read twice. */}
                {showTitle ? (
                  <DialogDescription className="sr-only">
                    {addedLabel}
                  </DialogDescription>
                ) : null}

                <div
                  className="flex min-h-0 flex-1 flex-col max-md:overflow-y-auto md:flex-row"
                  ref={stage.scrollerRef}
                >
                  <div className="relative flex min-w-0 flex-col md:min-h-0 md:flex-1">
                    <CardStageMain
                      card={card}
                      cardLinks={guardedCardLinks}
                      getCurrentValue={getCurrentValue}
                      highlightJump={highlightJump}
                      highlights={highlights}
                      isReprocessing={isReprocessing}
                      onReprocess={onReprocess}
                      paletteColors={paletteColors}
                      readerControls={readerControls}
                      saveChanges={() => {
                        void saveChanges();
                      }}
                      stage={stage}
                      thumbnail={linkThumbnail}
                      title={heading.title}
                      updateContent={editContent}
                    />
                  </div>

                  <aside
                    aria-label={t("header.detailsLabel")}
                    className="border-border/60 shrink-0 max-md:border-t md:w-72 md:overflow-y-auto md:border-l lg:w-80 xl:w-[21rem]"
                    ref={asideRef}
                  >
                    {primary && showsSidebarActions && actionsScrolledPast ? (
                      <PinnedCardActions
                        actions={sidebarActions}
                        primary={primary}
                        renderMenu={renderMenu}
                      />
                    ) : null}
                    <div className="border-border/60 space-y-4 border-b px-5 pt-5 pb-5">
                      {sidebarTitle}
                      {primary && isDeleted ? (
                        <TrashActions
                          isMobile={isMobile}
                          onDeleteForever={() =>
                            setIsPermanentDeleteConfirmOpen(true)
                          }
                          onRestore={() => act("restore")}
                          primary={primary}
                        />
                      ) : null}
                      {primary && showsSidebarActions ? (
                        <SidebarActionCells
                          actions={sidebarActions}
                          actionsRef={setActionsElement}
                          primary={primary}
                          renderMenu={renderMenu}
                        />
                      ) : null}
                    </div>
                    <CardMetadataPanel
                      addedInHeader={!showTitle}
                      backlinks={backlinks}
                      card={card}
                      getCurrentValue={getCurrentValue}
                      highlights={
                        highlights?.highlights
                          ? {
                              items: highlights.highlights,
                              onJump: stage.available
                                ? jumpToHighlight
                                : undefined,
                              onRemove: (highlight) => {
                                fire(highlights.remove(highlight));
                              },
                            }
                          : undefined
                      }
                      image={
                        imageControl
                          ? {
                              busy: imageControl.isBusy,
                              onReplace: () => imageInputRef.current?.click(),
                              onReset: card.thumbnailOverridden
                                ? imageControl.reset
                                : undefined,
                            }
                          : undefined
                      }
                      notesRef={notesRef}
                      onCommit={commit}
                      onEditLink={
                        card.type === "link" && card.url && !isDeleted
                          ? () => setIsEditLinkOpen(true)
                          : undefined
                      }
                      onNotesChange={editNotes}
                      onOpenCard={openLinkedCard}
                      onOpenFolders={
                        isDeleted ? undefined : () => setIsFoldersOpen(true)
                      }
                      onTagClick={onTagClick}
                      tags={{ ...tags, inputRef: tagInputRef }}
                    />
                  </aside>
                </div>

                {isMobile && primary ? (
                  <MobileCardActionBar
                    favoriteLabel={favoriteLabel}
                    hasNext={hasNext}
                    hasPrevious={hasPrevious}
                    onFavorite={toggleFavorite}
                    onStep={step}
                    primary={primary}
                    renderMenu={renderMenu}
                  />
                ) : null}
              </div>
              {/* After the card, so Tab reaches the card's own controls first. */}
              {isMobile ? null : (
                <>
                  {hasPrevious || hasNext ? (
                    <>
                      <GutterNavButton
                        direction="previous"
                        enabled={hasPrevious}
                        onStep={step}
                      />
                      <GutterNavButton
                        direction="next"
                        enabled={hasNext}
                        onStep={step}
                      />
                    </>
                  ) : null}
                  {closeButton}
                </>
              )}
            </>
          ) : (
            <>
              <DialogTitle className="sr-only">
                {t("header.loadingTitle")}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {t("header.loadingDescription")}
              </DialogDescription>
              <CardModalSkeleton />
            </>
          )}
        </DialogContent>
      </Dialog>

      {card ? (
        <CardFoldersDialog
          cardId={card.id}
          folderIds={(card.folderIds ?? []) as string[]}
          onOpenChange={setIsFoldersOpen}
          open={isFoldersOpen}
        />
      ) : null}

      {card?.type === "link" && card.url ? (
        <EditLinkDialog
          card={{ id: card.id, url: card.url }}
          onOpenChange={setIsEditLinkOpen}
          open={isEditLinkOpen}
        />
      ) : null}

      <ConfirmDialog
        confirmLabel={tDialog("confirm")}
        description={tDialog("description")}
        onConfirm={() => act("deleteForever")}
        onOpenChange={setIsPermanentDeleteConfirmOpen}
        open={isPermanentDeleteConfirmOpen}
        title={tDialog("title")}
      />
    </>
  );
}

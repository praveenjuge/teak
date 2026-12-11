import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { doneActionLabel } from "@teak/shared/linkCategories";
import type { DragEvent, KeyboardEvent } from "react";
import { memo, use, useRef } from "react";
import {
  ArrowUpRight,
  Check,
  CircleCheck,
  Copy,
  Ellipsis,
  ExternalLink,
  Folder as FolderIcon,
  FolderMinus,
  Heart,
  LoaderCircle,
  Pencil,
  RefreshCw,
} from "vadivam-react";
import { CardContent, Card as UICard } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppStore } from "@/lib/appStore";
import { openCardLink } from "@/lib/openCardLink";
import { cardQueries } from "@/lib/queries/cards";
import { fire } from "@/lib/scoped";
import { useCopyCard } from "../../hooks/useCardClipboard";
import { useIsApplePlatform } from "../../hooks/useIsApplePlatform";
import { useReprocessCard } from "../../hooks/useReprocessCard";
import {
  actsWhileSelecting,
  type CardActionId,
  cardActionAvailable,
  cardActionKeyName,
  cardActionLabel,
  cardActionShortcut,
  cardAriaKeyShortcuts,
  copyCardShortcut,
  GRID_CARD_ACTIONS,
} from "../../lib/cardActions";
import {
  cardFileFormat,
  cardTitle,
  linkCardTitle as linkTitleOf,
} from "../../lib/cardTypes";
import { CARD_DRAG_TYPE } from "../../lib/folders";
import { isCopyCardKey } from "../../lib/gridKeys";
import type { LinkTitleTranslator } from "../../lib/linkTitle";
import { runMenuItemShortcut } from "../../lib/menuShortcuts";
import { prefetchCardModalMedia } from "../../lib/prefetchCardMedia";
import { cn } from "../../lib/utils";
import { preloadCardModal } from "../card-modal/LazyCardModal";
import {
  prefetchFileTextPreview,
  previewsAsText,
  textPreviewKey,
} from "../card-previews/fileTextPreviewCache";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import { preloadMarkdownTextEditor } from "../text-editor/MarkdownTextEditor";
import {
  CardActionIcon,
  cardActionIcon,
  cardActionIconClass,
} from "./CardActionIcon";
import { CardBody, hasCardFooter } from "./CardBody";
import {
  CardMenuEntries,
  type CardMenuEntry,
  QuickActionButton,
} from "./CardMenu";
import { CARD_MARK, isCardProcessing } from "./cardDisplay";
import { CARD_ID_ATTRIBUTE } from "./cardElement";
import { FirstPaintCopyContext } from "./firstPaintCopy";
import { useLinkCardImage } from "./linkCardImage";
import type { CardProps, CardWithUrls } from "./types";
import { isOptimisticCard } from "./types";

const MAX_ACCESSIBLE_LABEL_LENGTH = 120;
const HOVER_DETAIL_DELAY_MS = 120;

type AccessibleLabelTranslator = TeakTranslator<"cards.accessibleLabel">;

export function getCardAccessibleLabel(
  card: Pick<
    CardWithUrls,
    | "content"
    | "fileName"
    | "linkPreviewStatus"
    | "linkPreviewTitle"
    | "metadataTitle"
    | "metadataTitleEdited"
    | "type"
    | "url"
  >,
  t: AccessibleLabelTranslator,
  linkTitle: LinkTitleTranslator
): string {
  const type = card.type || "card";
  const title = cardTitle(card, linkTitle);
  if (!title) {
    return t("untitled", { type });
  }
  const clipped =
    title.length > MAX_ACCESSIBLE_LABEL_LENGTH
      ? `${title.slice(0, MAX_ACCESSIBLE_LABEL_LENGTH - 1)}…`
      : title;
  return t("titled", { title: clipped, type });
}

export const Card = memo(function Card({
  actions = GRID_CARD_ACTIONS,
  card,
  onAction,
  onClick,
  onEditFolders,
  onEditLink,
  isSelectionMode,
  isSelected,
  isPriority = false,
  isTabStop = true,
  nativeDrag = true,
  onRemoveFromFolder,
}: CardProps) {
  const t = useTranslations("cards");
  const tLabel = useTranslations("cards.accessibleLabel");
  const apple = useIsApplePlatform();
  const tLinkTitle = useTranslations("lib.linkTitle");
  const { copy: copyCard } = useCopyCard();
  const { pendingCardId: reprocessingCardId, reprocess } = useReprocessCard();
  const isOptimistic = isOptimisticCard(card.id);
  const isFirstPaintCopy = use(FirstPaintCopyContext);
  const cardRef = useRef<HTMLDivElement>(null);
  const store = useAppStore();
  const detailTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );
  const canPrefetchDetail = Boolean(
    onClick && !(isOptimistic || isFirstPaintCopy || isSelectionMode)
  );
  const fileFormat = card.type === "document" ? cardFileFormat(card) : null;

  const prefetchDocumentPreview = () => {
    if (isOptimistic || !card.fileUrl || !previewsAsText(fileFormat)) {
      return;
    }

    void prefetchFileTextPreview({
      cacheKey: textPreviewKey({
        cardId: card.id,
        fileUrl: card.fileUrl,
      }),
      fileUrl: card.fileUrl,
    }).catch(() => undefined);
  };

  const handlePrefetch = () => {
    if (isOptimistic) {
      return;
    }
    preloadCardModal().catch(() => undefined);
    prefetchDocumentPreview();
    prefetchCardModalMedia(card);
  };

  const cancelDetailPrefetch = () => {
    clearTimeout(detailTimer.current);
    detailTimer.current = undefined;
  };
  const prefetchDetail = () => {
    cancelDetailPrefetch();
    if (!canPrefetchDetail) {
      return;
    }
    fire(store.prefetch(cardQueries.byUrlId({ id: card.id })));
    if (card.type === "text") {
      preloadMarkdownTextEditor().catch(() => undefined);
    }
  };
  const handleHover = () => {
    handlePrefetch();
    if (!canPrefetchDetail) {
      return;
    }
    cancelDetailPrefetch();
    detailTimer.current = setTimeout(() => {
      if (cardRef.current?.isConnected) {
        prefetchDetail();
      }
    }, HOVER_DETAIL_DELAY_MS);
  };
  const handleOpenIntent = () => {
    handlePrefetch();
    prefetchDetail();
  };

  const handleClick = () => {
    if (isOptimistic) {
      return;
    }
    prefetchDetail();
    const rect = cardRef.current?.getBoundingClientRect();
    onClick?.(
      card,
      rect && {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      }
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleClick();
      return;
    }
    if (
      canCopy &&
      isCopyCardKey(event, apple) &&
      (window.getSelection()?.isCollapsed ?? true)
    ) {
      event.preventDefault();
      handleCopy();
    }
  };

  const offers = (action: CardActionId) =>
    actions.has(action) && cardActionAvailable(action, card);
  const canCopy = offers("copy");
  const runAction = (action: CardActionId) => {
    if (!isOptimistic) {
      onAction?.(action, card);
    }
  };

  const handleReprocess = () => {
    if (isOptimistic) {
      return;
    }
    void reprocess(card.id);
  };

  const handleCopy = () => {
    if (!isOptimistic) {
      copyCard(card);
    }
  };

  const openLink = () => {
    openCardLink(card);
  };

  const linkCardTitle = linkTitleOf(card, tLinkTitle);
  const { image: linkImage, onImageError: handleLinkImageError } =
    useLinkCardImage(card);

  const isProcessing =
    !(isOptimistic || card.isDeleted) && isCardProcessing(card);
  const showQuickActions = !(isOptimistic || isSelectionMode);
  const marks = isOptimistic ? null : (
    <CardMarks
      doneLabel={
        card.completedAt
          ? t("link.markedAs", {
              verb: doneActionLabel(card.linkCategory),
            })
          : undefined
      }
      isFavorited={Boolean(card.isFavorited)}
    />
  );
  const footer = hasCardFooter(card);

  const canDrag =
    nativeDrag && !(isOptimistic || isSelectionMode || card.isDeleted);
  const handleDragStart = (event: DragEvent<HTMLElement>) => {
    event.dataTransfer.clearData();
    event.dataTransfer.setData(CARD_DRAG_TYPE, card.id);
    event.dataTransfer.effectAllowed = "copy";
  };

  const copyLabel = cardActionLabel("copy", card);
  const copyMenuLabel = copyLabel ? t(`menu.${copyLabel}`) : "";

  // While cards are selected, F, T, E and Delete act on the selection, so
  // only the keys that still act on this card show.
  const shortcutFor = (action: CardActionId) =>
    isSelectionMode && !actsWhileSelecting(action)
      ? undefined
      : cardActionShortcut(action, apple);
  const actionEntry = (action: CardActionId): CardMenuEntry[] => {
    if (!offers(action)) {
      return [];
    }
    const label =
      action === "select" && isSelectionMode && isSelected
        ? "deselect"
        : cardActionLabel(action, card);
    return [
      {
        destructive: action === "deleteForever",
        icon: cardActionIcon(action, card),
        iconClassName: cardActionIconClass(action, card),
        id: action,
        label: label ? t(`menu.${label}`) : "",
        onSelect: () => runAction(action),
        shortcut: shortcutFor(action),
      },
    ];
  };
  const menuItems: CardMenuEntry[] = [
    ...(card.url && !card.isDeleted
      ? [
          {
            icon: ExternalLink,
            id: "openLink",
            label: t("menu.openLink"),
            onSelect: openLink,
          },
        ]
      : []),
    ...(canCopy
      ? [
          {
            icon: Copy,
            id: "copy",
            label: copyMenuLabel,
            onSelect: handleCopy,
            shortcut: copyCardShortcut(apple),
          },
        ]
      : []),
    ...actionEntry("select"),
    ...actionEntry("restore"),
    ...(offers("deleteForever")
      ? [
          { separator: "before-delete-forever" },
          ...actionEntry("deleteForever"),
        ]
      : []),
    ...actionEntry("addTags"),
    ...(onEditFolders && !card.isDeleted
      ? [
          {
            icon: FolderIcon,
            id: "folders",
            label: t("menu.folders"),
            onSelect: () => {
              if (!isOptimistic) {
                onEditFolders(card.id);
              }
            },
          },
        ]
      : []),
    ...(onRemoveFromFolder && !card.isDeleted
      ? [
          {
            icon: FolderMinus,
            id: "removeFromFolder",
            label: t("menu.removeFromFolder"),
            onSelect: () => {
              if (!isOptimistic) {
                onRemoveFromFolder(card.id);
              }
            },
          },
        ]
      : []),
    ...actionEntry("favorite"),
    ...actionEntry("pin"),
    ...(onEditLink && !card.isDeleted && card.type === "link" && card.url
      ? [
          {
            icon: Pencil,
            id: "editLink",
            label: t("menu.editLink"),
            onSelect: () => {
              if (!isOptimistic) {
                onEditLink(card.id);
              }
            },
          },
        ]
      : []),
    ...(card.isDeleted
      ? []
      : [
          {
            disabled: reprocessingCardId === card.id,
            icon: RefreshCw,
            id: "refreshDetails",
            label: t("menu.refreshDetails"),
            onSelect: handleReprocess,
          },
        ]),
    ...actionEntry("archive"),
    ...(offers("moveToTrash")
      ? [{ separator: "before-delete" }, ...actionEntry("moveToTrash")]
      : []),
  ];

  const showHoverSelect =
    !(isOptimistic || isSelectionMode) && offers("select");

  return (
    <ContextMenu disabled={isOptimistic}>
      <ContextMenuTrigger
        render={
          <div
            className="group/card relative isolate"
            data-card-shell=""
            data-selected={isSelected || undefined}
          >
            <UICard
              aria-disabled={isOptimistic || undefined}
              aria-keyshortcuts={
                isOptimistic
                  ? undefined
                  : cardAriaKeyShortcuts(card, actions, {
                      apple,
                      selecting: Boolean(isSelectionMode),
                    })
              }
              aria-label={getCardAccessibleLabel(card, tLabel, tLinkTitle)}
              aria-pressed={isSelectionMode ? Boolean(isSelected) : undefined}
              className={cn(
                // The focus and selection rings sit on the tile itself (see
                // CARD_SURFACE), so a link's name line stays outside them.
                "relative scroll-my-20 rounded-2xl border-0 bg-transparent p-0 contain-layout contain-style outline-none",
                isOptimistic ? "cursor-default opacity-70" : "cursor-pointer",
                card.isDeleted && "opacity-60"
              )}
              {...{
                [CARD_ID_ATTRIBUTE]:
                  isOptimistic || isFirstPaintCopy ? undefined : card.id,
              }}
              draggable={canDrag}
              onClick={handleClick}
              onDragStart={canDrag ? handleDragStart : undefined}
              onFocus={handleOpenIntent}
              onKeyDown={handleKeyDown}
              onPointerDown={handleOpenIntent}
              onPointerEnter={handleHover}
              onPointerLeave={cancelDetailPrefetch}
              ref={cardRef}
              role="button"
              tabIndex={isOptimistic || !isTabStop ? -1 : 0}
            >
              {isOptimistic && (
                <div className="absolute inset-0 z-10 flex items-center justify-center">
                  <LoaderCircle className="text-muted-foreground size-4 animate-spin" />
                </div>
              )}
              <CardContent className="p-0">
                <CardBody
                  card={card}
                  isPriority={isPriority}
                  link={{
                    image: linkImage,
                    onImageError: handleLinkImageError,
                    title: linkCardTitle,
                  }}
                  marks={footer ? marks : undefined}
                />
              </CardContent>
              {isProcessing ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-4 bottom-0 h-0.5 overflow-hidden rounded-full"
                >
                  <div className="animate-progress-slide bg-foreground/30 h-full w-1/3 rounded-full motion-reduce:animate-none" />
                </div>
              ) : null}
            </UICard>

            {isSelectionMode && !isOptimistic && (
              <div className="pointer-events-none absolute -top-2 -left-2 z-10">
                <Checkbox
                  aria-hidden="true"
                  checked={isSelected}
                  className="border-foreground/25 bg-background ring-background size-6 rounded-full shadow-sm ring-2"
                  tabIndex={-1}
                />
              </div>
            )}

            {showHoverSelect ? (
              <ShortcutTooltip
                keys={[cardActionKeyName("select") ?? ""]}
                label={t("menu.select")}
                side="top"
              >
                <button
                  aria-keyshortcuts={cardActionShortcut("select", apple)?.keys}
                  aria-label={t("menu.select")}
                  className="border-foreground/25 bg-background text-muted-foreground ring-background hover:text-foreground absolute -top-2 -left-2 z-20 flex size-6 items-center justify-center rounded-full border opacity-0 shadow-sm ring-2 transition-opacity duration-150 group-hover/card:opacity-100 group-has-[[data-slot=card]:focus-visible]/card:opacity-100 focus-visible:opacity-100"
                  onClick={() => runAction("select")}
                  tabIndex={-1}
                  type="button"
                >
                  <Check className="size-3.5" strokeWidth={2.5} />
                </button>
              </ShortcutTooltip>
            ) : null}

            {footer ? null : (
              <div className="pointer-events-none absolute right-2 bottom-2 z-10">
                {marks}
              </div>
            )}

            {showQuickActions && (
              <div className="pointer-events-none absolute top-2.5 right-2.5 z-20 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-has-[[data-slot=card]:focus-visible]/card:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
                {/* Without hover, only More shows: it holds every action. */}
                {card.url && !card.isDeleted && (
                  <QuickActionButton
                    className="pointer-coarse:hidden"
                    label={t("menu.openLink")}
                    onClick={openLink}
                  >
                    <ArrowUpRight />
                  </QuickActionButton>
                )}
                {offers("favorite") && (
                  <QuickActionButton
                    className="pointer-coarse:hidden"
                    label={t(
                      `menu.${cardActionLabel("favorite", card) ?? "favorite"}`
                    )}
                    onClick={() => runAction("favorite")}
                    pressed={Boolean(card.isFavorited)}
                    shortcut={[cardActionKeyName("favorite") ?? ""]}
                  >
                    <CardActionIcon action="favorite" card={card} />
                  </QuickActionButton>
                )}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger
                    render={
                      <QuickActionButton label={t("menu.moreActions")}>
                        <Ellipsis />
                      </QuickActionButton>
                    }
                  />
                  <DropdownMenuContent
                    align="end"
                    className="w-48"
                    onKeyDown={runMenuItemShortcut}
                  >
                    <CardMenuEntries
                      entries={menuItems}
                      Item={DropdownMenuItem}
                      Separator={DropdownMenuSeparator}
                      Shortcut={DropdownMenuShortcut}
                    />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>
        }
      />

      <ContextMenuContent className="w-48" onKeyDown={runMenuItemShortcut}>
        <CardMenuEntries
          entries={menuItems}
          Item={ContextMenuItem}
          Separator={ContextMenuSeparator}
          Shortcut={ContextMenuShortcut}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
});

/**
 * A card's favorite and done marks, in one spot on every card: its bottom
 * right corner, or the end of a link's or document's footer. Pinned cards
 * have their own row, so they carry no mark.
 */
function CardMarks({
  doneLabel,
  isFavorited,
}: {
  doneLabel?: string;
  isFavorited: boolean;
}) {
  if (!(doneLabel || isFavorited)) {
    return null;
  }
  return (
    <span className="flex shrink-0 items-center gap-1" data-card-marks="">
      {doneLabel ? (
        <span className={CARD_MARK}>
          <CircleCheck aria-label={doneLabel} role="img" />
        </span>
      ) : null}
      {isFavorited ? (
        <span aria-hidden="true" className={CARD_MARK}>
          <Heart className="fill-destructive text-destructive" />
        </span>
      ) : null}
    </span>
  );
}

import { doneActionLabel } from "@teak/convex/shared/linkCategories";
import { useTranslations } from "@teak/i18n/react";
import type { ReactElement, ReactNode } from "react";
import { Fragment } from "react";
import {
  Circle,
  CircleCheck,
  Copy,
  Download,
  FileDown,
  FolderPlus,
  Heart,
  RefreshCw,
  Sparkles,
} from "vadivam-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import type { ClientCard } from "@/lib/cardTypes";
import type { RunnableCardActionId } from "../../hooks/useCardActions";
import type { useRunAfterClose } from "../../hooks/useRunAfterClose";
import {
  type CardActionId,
  cardActionAvailable,
  cardActionLabel,
  cardActionShortcut,
} from "../../lib/cardActions";
import { runMenuItemShortcut } from "../../lib/menuShortcuts";
import { CardActionIcon } from "../cards/CardActionIcon";
import type { SavePdfControl } from "./CardMetadataPanel";

interface CardActionsMenuProps {
  canCopy: boolean;
  canDownload: boolean;
  card: ClientCard;
  finalFocus: ReturnType<typeof useRunAfterClose>["finalFocus"];
  isDownloading?: boolean;
  isMobile: boolean;
  isReprocessing?: boolean;
  onAction: (action: RunnableCardActionId) => void;
  onCopy: () => void;
  onDownload: () => void;
  onMoreLikeThis?: (cardId: string) => void;
  onOpenFolders: () => void;
  onReprocess?: () => void;
  savePdf?: SavePdfControl;
  trigger: ReactElement;
}

/** The open card's "More actions" menu, or nothing when it has no items. */
export function CardActionsMenu({
  canCopy,
  canDownload,
  card,
  finalFocus,
  isDownloading,
  isMobile,
  isReprocessing,
  onAction: act,
  onCopy: copyCard,
  onDownload: downloadFile,
  onMoreLikeThis,
  onOpenFolders: openFoldersFromMenu,
  onReprocess,
  savePdf,
  trigger,
}: CardActionsMenuProps) {
  const t = useTranslations("cardModal");
  const tMenu = useTranslations("cards.menu");
  const isDeleted = Boolean(card.isDeleted);
  const can = (action: CardActionId) => cardActionAvailable(action, card);
  const canToggleDone = can("done");
  const isDone = card.completedAt !== undefined;
  const doneVerb = doneActionLabel(card.metadata?.linkCategory?.category);
  const doneMenuLabel = isDone
    ? t("done.markAsNot", { verb: doneVerb })
    : t("done.markAs", { verb: doneVerb });
  const toggleFavorite = () => act("favorite");
  const toggleDone = () => act("done");
  const shortcut = (action: CardActionId) => cardActionShortcut(action);
  const actionLabel = (action: CardActionId) => {
    const label = cardActionLabel(action, card);
    return label ? tMenu(label) : "";
  };
  const favoriteLabel = actionLabel("favorite");
  const copyLabel = actionLabel("copy");

  // On a wide screen the sidebar's icon row holds favorite, done, copy and
  // folders, so the menu keeps only what's left. Phones keep them all.
  const menuGroups: ReactNode[][] = [];
  if (isMobile && !isDeleted) {
    menuGroups.push([
      <DropdownMenuItem
        aria-keyshortcuts={shortcut("favorite")?.keys}
        key="favorite"
        onClick={toggleFavorite}
      >
        <Heart />
        {favoriteLabel}
      </DropdownMenuItem>,
      canToggleDone ? (
        <DropdownMenuItem
          aria-keyshortcuts={shortcut("done")?.keys}
          key="done"
          onClick={toggleDone}
        >
          {isDone ? <CircleCheck /> : <Circle />}
          {doneMenuLabel}
        </DropdownMenuItem>
      ) : null,
      <DropdownMenuItem key="folder" onClick={openFoldersFromMenu}>
        <FolderPlus />
        {t("menu.addToFolder")}
      </DropdownMenuItem>,
    ]);
  }
  if (isMobile && canCopy) {
    menuGroups.push([
      <DropdownMenuItem
        aria-keyshortcuts={shortcut("copy")?.keys}
        key="copy"
        onClick={copyCard}
      >
        <Copy />
        {copyLabel}
      </DropdownMenuItem>,
    ]);
  }
  menuGroups.push([
    canDownload && card.url ? (
      <DropdownMenuItem
        disabled={isDownloading}
        key="download"
        onClick={downloadFile}
      >
        <Download />
        {t("menu.download")}
      </DropdownMenuItem>
    ) : null,
    savePdf && !isDeleted ? (
      <DropdownMenuItem
        aria-busy={savePdf.isSaving}
        disabled={savePdf.isSaving}
        key="pdf"
        onClick={savePdf.save}
      >
        {savePdf.isSaving ? <Spinner /> : <FileDown />}
        {savePdf.isSaving ? t("menu.savingPdf") : t("menu.savePdf")}
      </DropdownMenuItem>
    ) : null,
  ]);
  if (!isDeleted) {
    menuGroups.push([
      onMoreLikeThis ? (
        <DropdownMenuItem
          key="more-like-this"
          onClick={() => onMoreLikeThis(card._id)}
        >
          <Sparkles />
          {t("menu.moreLikeThis")}
        </DropdownMenuItem>
      ) : null,
      onReprocess ? (
        <DropdownMenuItem
          disabled={isReprocessing}
          key="refresh"
          onClick={onReprocess}
        >
          {isReprocessing ? <Spinner /> : <RefreshCw />}
          {t("menu.refreshDetails")}
        </DropdownMenuItem>
      ) : null,
    ]);
    menuGroups.push([
      ...(["pin", "archive", "moveToTrash"] as const).map((action) =>
        can(action) ? (
          <DropdownMenuItem
            aria-keyshortcuts={shortcut(action)?.keys}
            key={action}
            onClick={() => act(action)}
            variant={action === "moveToTrash" ? "destructive" : undefined}
          >
            <CardActionIcon action={action} card={card} />
            {actionLabel(action)}
            <DropdownMenuShortcut aria-hidden>
              {shortcut(action)?.label}
            </DropdownMenuShortcut>
          </DropdownMenuItem>
        ) : null
      ),
    ]);
  }
  const shownMenuGroups = menuGroups
    .map((group) => group.filter(Boolean))
    .filter((group) => group.length > 0);

  return shownMenuGroups.length > 0 ? (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent
        align="end"
        className="w-60"
        finalFocus={finalFocus}
        onKeyDown={runMenuItemShortcut}
      >
        {shownMenuGroups.map((group, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: groups keep their order.
          <Fragment key={index}>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuGroup>{group}</DropdownMenuGroup>
          </Fragment>
        ))}
        {isMobile ? null : (
          <DropdownMenuLabel className="mt-1 border-t pt-2 font-normal text-muted-foreground text-xs">
            {t.rich("menu.shortcutsHint", {
              kbd: (chunks) => <kbd className="font-sans">{chunks}</kbd>,
            })}
          </DropdownMenuLabel>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;
}

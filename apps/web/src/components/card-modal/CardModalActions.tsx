import { useTranslations } from "@teak/i18n/react";
import type { ReactElement, ReactNode, Ref } from "react";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Download,
  Ellipsis,
  Heart,
  RotateCcw,
  Trash,
} from "vadivam-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ClientCard } from "@/lib/cardTypes";
import { cn } from "../../lib/utils";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import {
  ActionCell,
  SIDEBAR_PRIMARY_CLASS,
  SIDEBAR_PRIMARY_COMPACT_CLASS,
} from "./CardSidebarHeader";
import { gutterNavStyle } from "./cardModalFrame";
import { HeaderIconButton } from "./HeaderIconButton";

export interface SidebarAction {
  caption: string;
  icon: ReactNode;
  id: string;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  shortcut?: readonly string[];
  tone?: "primary";
}

export interface PrimaryAction {
  canDownload: boolean;
  card: ClientCard;
  downloadFile: () => void;
  isDownloading?: boolean;
  openLink: () => void;
}

export type RenderMenu = (trigger: ReactElement) => ReactNode;

export function PrimaryCardButton({
  canDownload,
  card,
  downloadFile,
  isDownloading,
  openLink,
  style,
}: PrimaryAction & { style: "full" | "compact" | "quiet" }) {
  const t = useTranslations("cardModal");
  const className = {
    full: SIDEBAR_PRIMARY_CLASS,
    compact: SIDEBAR_PRIMARY_COMPACT_CLASS,
    quiet: "h-8 w-full rounded-full",
  }[style];
  const variant = style === "quiet" ? "secondary" : undefined;
  if (card.url && !card.isDeleted) {
    return (
      <ShortcutTooltip keys={["O"]} label={t("header.openTooltip")}>
        <Button
          aria-keyshortcuts="O"
          className={className}
          onClick={openLink}
          size="sm"
        >
          {t("header.open")}
          <ArrowUpRight />
        </Button>
      </ShortcutTooltip>
    );
  }
  // A file with a URL downloads from the menu, which Trash doesn't have.
  if (canDownload && (!card.url || style === "quiet")) {
    return (
      <ShortcutTooltip keys={["O"]} label={t("header.downloadTooltip")}>
        <Button
          aria-busy={isDownloading}
          aria-keyshortcuts="O"
          className={className}
          disabled={isDownloading}
          onClick={downloadFile}
          size="sm"
          variant={variant}
        >
          {isDownloading ? <Spinner /> : <Download />}
          {isDownloading ? t("header.downloading") : t("header.download")}
        </Button>
      </ShortcutTooltip>
    );
  }
  return null;
}

export function SidebarActionCells({
  actions,
  actionsRef,
  primary,
  renderMenu,
}: {
  actions: SidebarAction[];
  actionsRef: Ref<HTMLDivElement>;
  primary: PrimaryAction;
  renderMenu: RenderMenu;
}) {
  const t = useTranslations("cardModal");
  const tc = useTranslations("common");
  return (
    <div className="space-y-2" ref={actionsRef}>
      <PrimaryCardButton {...primary} style="full" />
      <div className="grid auto-cols-fr grid-flow-col gap-0.5">
        {actions.map((action) => (
          <ActionCell
            caption={action.caption}
            key={action.id}
            label={action.label}
            onClick={action.onClick}
            pressed={action.pressed}
            shortcut={action.shortcut}
            tone={action.tone}
          >
            {action.icon}
          </ActionCell>
        ))}
        {renderMenu(
          <ActionCell caption={tc("more")} label={t("menu.moreActions")}>
            <Ellipsis />
          </ActionCell>
        )}
      </div>
    </div>
  );
}

export function PinnedCardActions({
  actions,
  primary,
  renderMenu,
}: {
  actions: SidebarAction[];
  primary: PrimaryAction;
  renderMenu: RenderMenu;
}) {
  const t = useTranslations("cardModal");
  return (
    <div className="sticky top-0 z-20 h-0">
      <div
        className="fade-in-0 slide-in-from-top-1 animate-in border-border/60 bg-background/95 flex items-center gap-1 border-b px-5 py-2 backdrop-blur duration-150"
        data-testid="pinned-card-actions"
      >
        <PrimaryCardButton {...primary} style="compact" />
        <span className="flex-1" />
        {actions.map((action) => (
          <HeaderIconButton
            className={cn(
              action.pressed && action.tone === "primary" && "text-primary"
            )}
            key={action.id}
            label={action.label}
            onClick={action.onClick}
            pressed={action.pressed}
            shortcut={action.shortcut}
          >
            {action.icon}
          </HeaderIconButton>
        ))}
        {renderMenu(
          <HeaderIconButton label={t("menu.moreActions")}>
            <Ellipsis />
          </HeaderIconButton>
        )}
      </div>
    </div>
  );
}

export function TrashActions({
  isMobile,
  onDeleteForever,
  onRestore,
  primary,
}: {
  isMobile: boolean;
  onDeleteForever: () => void;
  onRestore: () => void;
  primary: PrimaryAction;
}) {
  const t = useTranslations("cardModal");
  return (
    <div className="space-y-2">
      <p
        className="text-muted-foreground flex items-center gap-1.5 text-sm"
        role="status"
      >
        <Trash aria-hidden="true" className="size-3.5" />
        {t("trash.inTrash")}
      </p>
      <Button className={SIDEBAR_PRIMARY_CLASS} onClick={onRestore} size="sm">
        <RotateCcw />
        {t("trash.restore")}
      </Button>
      {isMobile ? null : <PrimaryCardButton {...primary} style="quiet" />}
      <Button
        className="text-destructive hover:bg-destructive/10 hover:text-destructive h-8 w-full rounded-full"
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          onDeleteForever();
        }}
        size="sm"
        variant="ghost"
      >
        <Trash />
        {t("trash.deleteForever")}
      </Button>
    </div>
  );
}

export function GutterNavButton({
  direction,
  enabled,
  onStep,
}: {
  direction: "previous" | "next";
  enabled: boolean;
  onStep: (direction: 1 | -1) => void;
}) {
  const t = useTranslations("cardModal");
  const previous = direction === "previous";
  return (
    <HeaderIconButton
      className={cn(
        // Disabled at either end, it still catches a quick extra click,
        // which would otherwise land on the backdrop and close the card.
        "bg-background/90 text-foreground ring-border/60 hover:bg-background absolute top-1/2 size-10 -translate-y-1/2 shadow-md ring-1 disabled:pointer-events-auto disabled:cursor-default disabled:opacity-0 [&_svg]:size-5"
      )}
      disabled={!enabled}
      label={previous ? t("header.previousCard") : t("header.nextCard")}
      onClick={() => onStep(previous ? -1 : 1)}
      shortcut={[previous ? "←" : "→"]}
      style={gutterNavStyle(previous ? "left" : "right")}
      tooltipSide={previous ? "right" : "left"}
    >
      {previous ? <ChevronLeft /> : <ChevronRight />}
    </HeaderIconButton>
  );
}

export function MobileCardActionBar({
  favoriteLabel,
  hasNext,
  hasPrevious,
  onFavorite,
  onStep,
  primary,
  renderMenu,
}: {
  favoriteLabel: string;
  hasNext: boolean;
  hasPrevious: boolean;
  onFavorite: () => void;
  onStep: (direction: 1 | -1) => void;
  primary: PrimaryAction;
  renderMenu: RenderMenu;
}) {
  const t = useTranslations("cardModal");
  const { card } = primary;
  return (
    <nav
      aria-label={t("header.actionsLabel")}
      className="bg-background flex shrink-0 items-center gap-1 border-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      {hasPrevious || hasNext ? (
        <>
          <HeaderIconButton
            disabled={!hasPrevious}
            label={t("header.previousCard")}
            onClick={() => onStep(-1)}
          >
            <ChevronLeft />
          </HeaderIconButton>
          <HeaderIconButton
            disabled={!hasNext}
            label={t("header.nextCard")}
            onClick={() => onStep(1)}
          >
            <ChevronRight />
          </HeaderIconButton>
        </>
      ) : null}
      <span className="flex-1" />
      {card.isDeleted ? null : (
        <HeaderIconButton
          label={favoriteLabel}
          onClick={onFavorite}
          pressed={Boolean(card.isFavorited)}
        >
          <Heart
            className={cn(
              card.isFavorited && "fill-destructive text-destructive"
            )}
          />
        </HeaderIconButton>
      )}
      {renderMenu(
        <HeaderIconButton label={t("menu.moreActions")}>
          <Ellipsis />
        </HeaderIconButton>
      )}
      <PrimaryCardButton {...primary} style="compact" />
    </nav>
  );
}

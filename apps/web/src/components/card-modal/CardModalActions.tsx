import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import type { ReactElement, ReactNode, Ref } from "react";
import { RotateCcw, Trash } from "vadivam";
import { Ellipsis } from "vadivam-react";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import type { ClientCard } from "@/lib/cardTypes";
import { cn } from "../../lib/utils";
import { CardActionButton } from "./CardActionButton";
import {
  ACTION_CELL_CLASS,
  ActionCell,
  SIDEBAR_PRIMARY_CLASS,
  SIDEBAR_PRIMARY_COMPACT_CLASS,
} from "./CardSidebarHeader";
import { gutterNavStyle } from "./cardModalFrame";
import { HEADER_ICON_CLASS, HeaderIconButton } from "./HeaderIconButton";

export interface SidebarAction {
  caption: string;
  id: "favorite" | "copy" | "folder" | "done";
  label: string;
  onClick: () => void;
  pressed?: boolean;
  shortcut?: string;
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
  if (card.url && !card.isDeleted) {
    return (
      <CardActionButton
        className={buttonVariants({ size: "sm", className })}
        id="open"
        label={t("header.openTooltip")}
        onClick={openLink}
        shortcut="O"
        text={t("header.open")}
      />
    );
  }
  // A file with a URL downloads from the menu, which Trash doesn't have.
  if (canDownload && (!card.url || style === "quiet")) {
    return (
      <CardActionButton
        busy={isDownloading}
        className={buttonVariants({
          size: "sm",
          variant: style === "quiet" ? "secondary" : undefined,
          className,
        })}
        disabled={isDownloading}
        id="download"
        label={t("header.downloadTooltip")}
        onClick={downloadFile}
        shortcut="O"
        text={isDownloading ? t("header.downloading") : t("header.download")}
      />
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
    <div className="flex flex-col gap-2" ref={actionsRef}>
      <PrimaryCardButton {...primary} style="full" />
      <div className="grid auto-cols-fr grid-flow-col gap-0.5">
        {actions.map((action) => (
          <CardActionButton
            caption={action.caption}
            className={cn(
              ACTION_CELL_CLASS,
              action.pressed && action.tone === "primary"
                ? "text-primary hover:text-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
            id={action.id}
            key={action.id}
            label={action.label}
            onClick={action.onClick}
            pressed={action.pressed}
            shortcut={action.shortcut}
          />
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
          <CardActionButton
            className={cn(
              HEADER_ICON_CLASS,
              action.pressed && action.tone === "primary" && "text-primary"
            )}
            id={action.id}
            key={action.id}
            label={action.label}
            onClick={action.onClick}
            pressed={action.pressed}
            shortcut={action.shortcut}
          />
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

const deleteButton = Html.ref("DeleteForever", "button");
const TrashMessage = UiSchema.TaggedEnum({
  Restore: {},
  RequestDelete: {},
  Delete: {},
});
const TrashControl = Html.component({
  name: "TrashControl",
  props: Schema.Struct({
    status: Schema.optional(Schema.String),
    label: Schema.String,
  }),
  message: TrashMessage,
  events: TrashMessage,
  model: Schema.Struct({}),
}).make({
  init: () => ({}),
  update: ($, event) =>
    event._tag === "RequestDelete"
      ? $.run(
          HtmlCommand.focus(deleteButton, () => TrashMessage.Delete(), {
            preventScroll: true,
          })
        )
      : $.emit(event),
  view: (h) => {
    const p = h.props;
    const button = h.button.attrs({ "data-slot": "button", type: "button" });
    if (!p.status) {
      return button
        .ref(deleteButton)
        .class(
          buttonVariants({
            size: "sm",
            variant: "ghost",
            className:
              "text-destructive hover:bg-destructive/10 hover:text-destructive h-8 w-full rounded-full",
          })
        )
        .on("click", TrashMessage.RequestDelete())
        .children(Icon(h, Trash), p.label);
    }
    return h.div.class("space-y-2").children(
      h.p
        .attr("role", "status")
        .class("text-muted-foreground flex items-center gap-1.5 text-sm")
        .children(Icon(h, Trash, { class: "size-3.5" }), p.status),
      button
        .class(buttonVariants({ size: "sm", className: SIDEBAR_PRIMARY_CLASS }))
        .on("click", TrashMessage.Restore())
        .children(Icon(h, RotateCcw), p.label)
    );
  },
});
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
    <div className="flex flex-col gap-2">
      <EffectView
        component={TrashControl}
        onEmit={onRestore}
        props={{ status: t("trash.inTrash"), label: t("trash.restore") }}
      />
      {isMobile ? null : <PrimaryCardButton {...primary} style="quiet" />}
      <EffectView
        component={TrashControl}
        onEmit={onDeleteForever}
        props={{ label: t("trash.deleteForever") }}
      />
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
    <CardActionButton
      className={cn(
        HEADER_ICON_CLASS,
        // Disabled at either end, it still catches a quick extra click,
        // which would otherwise land on the backdrop and close the card.
        "bg-background/90 text-foreground ring-border/60 hover:bg-background absolute top-1/2 size-10 -translate-y-1/2 shadow-md ring-1 disabled:pointer-events-auto disabled:cursor-default disabled:opacity-0 [&_svg]:size-5"
      )}
      disabled={!enabled}
      id={direction}
      label={previous ? t("header.previousCard") : t("header.nextCard")}
      onClick={() => onStep(previous ? -1 : 1)}
      shortcut={previous ? "←" : "→"}
      side={previous ? "right" : "left"}
      style={gutterNavStyle(previous ? "left" : "right")}
    />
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
          <CardActionButton
            className={HEADER_ICON_CLASS}
            disabled={!hasPrevious}
            id="previous"
            label={t("header.previousCard")}
            onClick={() => onStep(-1)}
          />
          <CardActionButton
            className={HEADER_ICON_CLASS}
            disabled={!hasNext}
            id="next"
            label={t("header.nextCard")}
            onClick={() => onStep(1)}
          />
        </>
      ) : null}
      <span className="flex-1" />
      {card.isDeleted ? null : (
        <CardActionButton
          className={HEADER_ICON_CLASS}
          id="favorite"
          label={favoriteLabel}
          onClick={onFavorite}
          pressed={!!card.isFavorited}
        />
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

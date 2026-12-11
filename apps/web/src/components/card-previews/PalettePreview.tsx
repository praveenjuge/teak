import { useTranslations } from "@teak/i18n/react";
import type { Effect } from "effect";
import { X } from "vadivam-react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { ClientCard } from "@/lib/cardTypes";
import { fire } from "@/lib/scoped";
import { copyColorHexToClipboard } from "../../lib/clipboard";
import { AddColorPopover } from "./AddColorPopover";

interface PalettePreviewProps {
  card: ClientCard;
  /**
   * Hides "Add color" while the palette holds its most colors. An add that is
   * still saving keeps its popover, so a failed save keeps the typed color.
   */
  isFull?: boolean;
  onAddColor?: (hex: string) => Effect.Effect<boolean>;
  onRemoveColor?: (hex: string) => void;
}

export function PalettePreview({
  card,
  isFull = false,
  onAddColor,
  onRemoveColor,
}: PalettePreviewProps) {
  const t = useTranslations("cardPreviews.palette");
  const colors = card.colors || [];

  // One layout for an empty palette and a filled one, so the popover stays the
  // same instance (with its typed color) while the first color saves.
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4">
      {colors.length === 0 ? (
        <p className="text-muted-foreground flex h-32 items-center">
          {t("empty")}
        </p>
      ) : (
        <div className="flex w-full max-w-3xl flex-wrap overflow-hidden rounded-2xl border">
          {colors.map((color) => (
            <PaletteSwatch
              hex={color.hex}
              key={color.hex}
              onRemove={onRemoveColor}
            />
          ))}
        </div>
      )}
      {onAddColor ? (
        <AddColorPopover
          colors={colors}
          isFull={isFull}
          onAddColor={onAddColor}
        />
      ) : null}
    </div>
  );
}

interface PaletteSwatchProps {
  hex: string;
  onRemove?: (hex: string) => void;
}

function PaletteSwatch({ hex, onRemove }: PaletteSwatchProps) {
  const t = useTranslations("cardPreviews.palette");
  const tClipboard = useTranslations("lib.clipboard");

  const swatch = (
    <div className="group relative flex h-32 min-w-24 flex-1 basis-0 md:h-56 md:min-w-28">
      <button
        aria-label={t("copy", { hex })}
        className="focus-visible:ring-ring/50 flex size-full cursor-pointer items-end justify-center p-4 outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        onClick={() => fire(copyColorHexToClipboard(hex, tClipboard))}
        style={{ backgroundColor: hex }}
        title={t("copy", { hex })}
        type="button"
      >
        <span className="bg-background/90 text-foreground group-hover:bg-background inline-flex h-8 items-center rounded-full px-3 text-sm font-medium tabular-nums shadow-xs transition-colors">
          {hex}
        </span>
      </button>
      {onRemove ? (
        <button
          aria-label={t("remove", { hex })}
          className="bg-background/90 text-foreground hover:bg-background focus-visible:ring-ring/50 absolute top-2 right-2 flex size-7 cursor-pointer items-center justify-center rounded-full opacity-0 shadow-xs transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-[3px] [@media(hover:none)]:opacity-100"
          onClick={() => onRemove(hex)}
          title={t("remove", { hex })}
          type="button"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  );

  if (!onRemove) {
    return swatch;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={swatch} />
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onRemove(hex)}>
          {t("removeColor")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

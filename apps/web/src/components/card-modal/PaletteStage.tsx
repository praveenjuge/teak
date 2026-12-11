import type { PaletteColorsControl } from "@/hooks/usePaletteColors";
import type { ClientCard } from "@/lib/cardTypes";
import { paletteEditing } from "@/lib/paletteColors";
import { fire } from "@/lib/scoped";
import { PalettePreview } from "../card-previews/PalettePreview";

export function PaletteStage({
  card,
  colors,
}: {
  card: ClientCard;
  colors?: PaletteColorsControl;
}) {
  const { canAdd, canEdit, canRemove } = paletteEditing(card);
  return (
    <PalettePreview
      card={card}
      isFull={!canAdd}
      onAddColor={colors && canEdit ? colors.addColor : undefined}
      onRemoveColor={
        colors && canRemove ? (hex) => fire(colors.removeColor(hex)) : undefined
      }
    />
  );
}

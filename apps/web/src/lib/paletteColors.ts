import {
  MAX_PALETTE_COLORS,
  normalizeHexColor,
} from "@teak/shared/utils/colorUtils";
import type { ClientCard } from "@/lib/cardTypes";

export type PaletteField = "addColor" | "removeColor";

/** A palette's colors once one is added or removed, as the server does it. */
export const editPaletteColors = (
  colors: ClientCard["colors"],
  field: PaletteField,
  hex: string
): NonNullable<ClientCard["colors"]> => {
  const current = colors ?? [];
  const key = normalizeHexColor(hex);
  const isSame = (color: { hex: string }) =>
    normalizeHexColor(color.hex) === key;
  if (field === "removeColor") {
    return current.filter((color) => !isSame(color));
  }
  return current.some(isSame) ? current : [...current, { hex }];
};

const distinctHexes = (colors: ClientCard["colors"]) =>
  new Set(
    (colors ?? []).map((color) => normalizeHexColor(color.hex) ?? color.hex)
  );

/** Whether a palette has `hex` (a normalized `#RRGGBB`) already. */
export const paletteHasColor = (
  colors: ClientCard["colors"],
  hex: string
): boolean => distinctHexes(colors).has(hex);

export const paletteEditing = (
  card: Pick<ClientCard, "colors" | "isDeleted" | "type">
): { canAdd: boolean; canEdit: boolean; canRemove: boolean } => {
  const editable = card.type === "palette" && !card.isDeleted;
  return {
    canAdd: editable && (card.colors?.length ?? 0) < MAX_PALETTE_COLORS,
    canEdit: editable,
    canRemove: editable && distinctHexes(card.colors).size > 1,
  };
};

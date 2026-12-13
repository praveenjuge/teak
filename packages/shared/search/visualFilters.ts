import { isColorCardType, isVisualStyleCardType } from "../constants";

export interface VisualFilters {
  hexFilters?: readonly string[];
  hueFilters?: readonly string[];
  styleFilters?: readonly string[];
}

interface VisualCard {
  colorHexes?: readonly string[];
  colorHues?: readonly string[];
  type: string;
  visualStyles?: readonly string[];
}

const holdsAny = (
  values: readonly string[] | undefined,
  wanted: readonly string[]
) => {
  const held = new Set(values ?? []);
  return wanted.some((value) => held.has(value));
};

export const matchesVisualFilters = (
  card: VisualCard,
  { styleFilters, hueFilters, hexFilters }: VisualFilters
): boolean => {
  if (
    styleFilters?.length &&
    !(
      isVisualStyleCardType(card.type) &&
      holdsAny(card.visualStyles, styleFilters)
    )
  ) {
    return false;
  }
  if (
    hueFilters?.length &&
    !(isColorCardType(card.type) && holdsAny(card.colorHues, hueFilters))
  ) {
    return false;
  }
  return !(
    hexFilters?.length &&
    !(isColorCardType(card.type) && holdsAny(card.colorHexes, hexFilters))
  );
};

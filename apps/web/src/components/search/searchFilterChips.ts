import type { TeakTranslator } from "@teak/shared/i18n";
import type { TimeFilter } from "@teak/shared";
import type {
  CardType,
  ColorHueBucket,
  VisualStyle,
} from "@teak/shared/constants";
import { timeFilterLabel } from "@/lib/timeFilterLabel";
import type { CardTypesTranslator } from "../cards/cardTypeLabel";
import type { FilterChip } from "./filterChips";
import {
  describeKeywordChip,
  describeQualifierChip,
} from "./searchSuggestions";

const VISUAL_STYLE_MESSAGE_KEYS = {
  abstract: "abstract",
  cinematic: "cinematic",
  dark: "dark",
  illustrative: "illustrative",
  minimal: "minimal",
  monochrome: "monochrome",
  moody: "moody",
  pastel: "pastel",
  photographic: "photographic",
  retro: "retro",
  surreal: "surreal",
  vintage: "vintage",
  vibrant: "vibrant",
  typographic: "typographic",
  "3d": "threeD",
  flat: "flat",
  geometric: "geometric",
  "hand-drawn": "handDrawn",
  futuristic: "futuristic",
} as const satisfies Record<VisualStyle, string>;

export interface SearchFilters {
  filterTags: CardType[];
  hexFilters: string[];
  hueFilters: ColorHueBucket[];
  keywordTags: string[];
  onRemoveFilter: (filter: CardType) => void;
  onRemoveHexFilter: (hex: string) => void;
  onRemoveHueFilter: (hue: ColorHueBucket) => void;
  onRemoveKeyword: (keyword: string) => void;
  onRemoveQualifier?: (qualifier: string) => void;
  onRemoveStyleFilter: (style: VisualStyle) => void;
  onRemoveTagFilter?: () => void;
  onRemoveTimeFilter: () => void;
  qualifierChips?: string[];
  similarAnchorTitle?: string;
  styleFilters: VisualStyle[];
  tagFilter?: string;
  timeFilter?: TimeFilter | null;
}

/** Every filter of a search as a chip, in the order the field shows them. */
export function searchFilterChips(
  {
    filterTags,
    hexFilters,
    hueFilters,
    keywordTags,
    onRemoveFilter,
    onRemoveHexFilter,
    onRemoveHueFilter,
    onRemoveKeyword,
    onRemoveQualifier,
    onRemoveStyleFilter,
    onRemoveTagFilter,
    onRemoveTimeFilter,
    qualifierChips = [],
    similarAnchorTitle,
    styleFilters,
    tagFilter,
    timeFilter,
  }: SearchFilters,
  {
    english,
    folderNames,
    locale,
    t,
    tDates,
    types,
  }: {
    english: boolean;
    /** Lowercase; undefined while the folders load. */
    folderNames: ReadonlySet<string> | undefined;
    locale: string | undefined;
    t: TeakTranslator<"search">;
    tDates: TeakTranslator<"search.dates">;
    types: CardTypesTranslator;
  }
): FilterChip[] {
  const chips: FilterChip[] = [];
  if (tagFilter) {
    chips.push({
      ariaLabel: t("bar.removeTagFilter", { tag: tagFilter }),
      icon: "tag",
      key: "tag-filter",
      label: tagFilter,
      onRemove: () => onRemoveTagFilter?.(),
    });
  }
  for (const chip of qualifierChips) {
    const described = describeQualifierChip(chip, similarAnchorTitle, t, types);
    if (!described) {
      continue;
    }
    const { excluded, qualifier, label, title } = described;
    const unknownFolder =
      qualifier.key === "folder" &&
      folderNames !== undefined &&
      !folderNames.has(qualifier.value.trim().toLowerCase());
    let icon: FilterChip["icon"];
    if (qualifier.key === "type") {
      icon = qualifier.value;
    } else if (qualifier.key === "text") {
      icon = "ocr";
    } else if (
      qualifier.key === "is" &&
      (qualifier.value === "archived" ||
        qualifier.value === "todo" ||
        qualifier.value === "gone" ||
        qualifier.value === "done")
    ) {
      icon = qualifier.value;
    } else {
      icon = unknownFolder ? "missing" : qualifier.key;
    }
    let ariaLabel = t("bar.removeQualifier", { kind: qualifier.key, label });
    if (unknownFolder) {
      ariaLabel = t("bar.removeUnknownFolder", {
        chip,
        folder: qualifier.value,
      });
    } else if (excluded) {
      ariaLabel = t("bar.removeExcludedQualifier", {
        kind: qualifier.key,
        label,
      });
    }
    chips.push({
      ariaLabel,
      dashed: unknownFolder,
      excluded,
      icon,
      key: `qualifier-${chip}`,
      label: unknownFolder ? t("bar.unknownFolder", { folder: label }) : label,
      prefix: unknownFolder ? undefined : title,
      onRemove: () => onRemoveQualifier?.(chip),
    });
  }
  for (const keyword of keywordTags) {
    const { excluded, group, label, unknownType } =
      describeKeywordChip(keyword);
    if (unknownType) {
      chips.push({
        ariaLabel: t("bar.removeUnknownType", { chip: keyword }),
        dashed: true,
        excluded,
        icon: "missing",
        key: `keyword-${keyword}`,
        label: t("bar.unknownType", { type: unknownType }),
        onRemove: () => onRemoveKeyword(keyword),
      });
      continue;
    }
    let icon: FilterChip["icon"] = "words";
    if (group) {
      icon = "group";
    } else if (label.startsWith('"')) {
      icon = "quote";
    }
    chips.push({
      ariaLabel: excluded
        ? t("bar.removeExcluded", { label })
        : t("bar.remove", { label }),
      excluded,
      icon,
      key: `keyword-${keyword}`,
      label,
      onRemove: () => onRemoveKeyword(keyword),
    });
  }
  if (timeFilter) {
    const timeLabel = timeFilterLabel(timeFilter, tDates, {
      english,
      locale,
    });
    chips.push({
      ariaLabel: t("bar.remove", { label: timeLabel }),
      icon: "time",
      key: "time-filter",
      label: timeLabel,
      onRemove: onRemoveTimeFilter,
    });
  }
  for (const filter of filterTags) {
    const typeLabel = types(filter);
    chips.push({
      ariaLabel: t("bar.removeType", { type: typeLabel }),
      icon: filter,
      key: `filter-${filter}`,
      label: typeLabel,
      onRemove: () => onRemoveFilter(filter),
    });
  }
  for (const style of styleFilters) {
    const styleLabel = t(`visualStyles.${VISUAL_STYLE_MESSAGE_KEYS[style]}`);
    chips.push({
      ariaLabel: t("bar.remove", { label: styleLabel }),
      icon: "like",
      key: `style-${style}`,
      label: styleLabel,
      onRemove: () => onRemoveStyleFilter(style),
    });
  }
  for (const hue of hueFilters) {
    const hueLabel = t(`colorHues.${hue}`);
    chips.push({
      ariaLabel: t("bar.remove", { label: hueLabel }),
      icon: "hue",
      key: `hue-${hue}`,
      label: hueLabel,
      onRemove: () => onRemoveHueFilter(hue),
    });
  }
  for (const hex of hexFilters) {
    chips.push({
      ariaLabel: t("bar.remove", { label: hex }),
      icon: "hex",
      key: `hex-${hex}`,
      label: hex,
      onRemove: () => onRemoveHexFilter(hex),
    });
  }
  return chips;
}

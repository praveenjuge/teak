import {
  Aperture,
  Archive,
  Banknote,
  Circle,
  CircleCheck,
  CircleSlash,
  Clock,
  Droplets,
  Folder,
  Globe,
  GlobeX,
  ListFilter,
  Parentheses,
  ScanText,
  Sparkles,
  Split,
  Star,
  Tag,
  TextSearch,
} from "vadivam";
import { cardTypeIcons } from "@/lib/cardTypeIcons";

export const filterIcons = {
  ...cardTypeIcons,
  tag: Tag,
  site: Globe,
  folder: Folder,
  is: Star,
  like: Sparkles,
  mood: Aperture,
  price: Banknote,
  ocr: ScanText,
  archived: Archive,
  done: CircleCheck,
  todo: Circle,
  gone: GlobeX,
  missing: CircleSlash,
  group: Parentheses,
  words: TextSearch,
  time: Clock,
  hue: Droplets,
};

/** The suggestions' icons: a filter's own, plus a bare `type:` and `OR`. */
export const suggestionIcons = {
  ...filterIcons,
  anyType: ListFilter,
  or: Split,
};

export const moreFiltersClass = "more-filters";

export interface FilterChip {
  ariaLabel: string;
  dashed?: boolean;
  excluded?: boolean;
  icon: keyof typeof filterIcons | "hex";
  key: string;
  label: string;
  onRemove: () => void;
  prefix?: string;
}

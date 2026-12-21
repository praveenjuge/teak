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
  Parentheses,
  ScanText,
  Sparkles,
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
  missing: CircleSlash,
  group: Parentheses,
  words: TextSearch,
  time: Clock,
  hue: Droplets,
};

export const moreFiltersClass =
  "bg-background text-muted-foreground ring-border/70 hover:text-foreground inline-flex h-6 shrink-0 items-center rounded-md px-1.5 text-xs font-medium shadow-xs ring-1";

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

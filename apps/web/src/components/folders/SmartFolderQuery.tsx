import { useTranslations } from "@teak/i18n/react";
import {
  formatSearchQualifier,
  parseSearchQuery,
  type SearchQualifier,
  searchExpressionParts,
} from "@teak/shared";
import { Record, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import {
  Aperture,
  Archive,
  Banknote,
  CircleSlash,
  Folder,
  Globe,
  Parentheses,
  ScanText,
  Search,
  Sparkles,
  Star,
  Tag,
} from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { cardTypeIcons } from "@/lib/cardTypeIcons";
import { cn } from "../../lib/utils";

import {
  describeKeywordChip,
  describeQualifierChip,
} from "../search/searchSuggestions";

interface SmartFolderQueryProps {
  className?: string;
  folderNames?: ReadonlySet<string>;
  inline?: boolean;
  query: string;
}

const icons = {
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
  missing: CircleSlash,
  group: Parentheses,
  words: Search,
};
function qualifierIcon(q: SearchQualifier): keyof typeof icons {
  if (q.key === "type") {
    return q.value;
  }
  if (q.key === "text") {
    return "ocr";
  }
  if (q.key === "is" && q.value === "archived") {
    return "archived";
  }
  return q.key;
}
const Chip = Schema.Struct({
  icon: Schema.Literals(Record.keys(icons)),
  label: Schema.String,
  title: Schema.optional(Schema.String),
  excluded: Schema.optional(Schema.Boolean),
});
const Query = Html.component({
  name: "SmartFolderQuery",
  model: Schema.Null,
  message: Schema.Never,
  props: Schema.Struct({
    chips: Schema.Array(Chip),
    excluded: Schema.String,
    inline: Schema.Boolean,
    label: Schema.String,
    query: Schema.String,
    className: Schema.String,
  }),
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const p = h.props;
    return h.ul
      .attrs({
        "aria-label": p.label,
        "data-inline": p.inline ? "true" : undefined,
        title: p.query,
      })
      .class(p.className)
      .children(
        p.chips.map((chip) =>
          h.li
            .class(
              "inline-flex h-6 max-w-[min(18rem,100%)] shrink-0 items-center gap-1 rounded-md px-2 text-xs",
              "in-data-[inline]:max-w-40 in-data-[inline]:min-w-10 in-data-[inline]:shrink in-data-[inline]:px-1.5",
              chip.icon === "missing"
                ? "text-muted-foreground border border-dashed"
                : "bg-secondary in-data-[inline]:bg-foreground/[0.06] in-data-[inline]:text-muted-foreground text-secondary-foreground"
            )
            .children(
              Icon(h, icons[chip.icon], { class: "size-3 shrink-0" }),
              chip.title &&
                h.span
                  .class("text-muted-foreground shrink-0")
                  .children(chip.title),
              chip.excluded &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("shrink-0")
                  .children("−"),
              chip.excluded && h.span.class("sr-only").children(p.excluded),
              h.span
                .class("truncate", chip.excluded && "text-muted-foreground")
                .attr("dir", "auto")
                .children(chip.label)
            )
        )
      );
  },
});
export function SmartFolderQuery({
  className,
  folderNames,
  inline = false,
  query,
}: SmartFolderQueryProps) {
  const t = useTranslations("folders.smartQuery");
  const tSearch = useTranslations("search");
  const types = useTranslations("cards.types");
  const parsed = parseSearchQuery(query);
  const qualifierChip = (
    qualifier: SearchQualifier,
    excluded = false
  ): typeof Chip.Type => {
    const chip = formatSearchQualifier(qualifier);
    const described = describeQualifierChip(chip, undefined, tSearch, types);
    const { label, title } = described ?? { label: qualifier.value, title: "" };
    const unknownFolder =
      qualifier.key === "folder" &&
      folderNames !== undefined &&
      !folderNames.has(qualifier.value.trim().toLowerCase());
    if (unknownFolder) {
      return {
        icon: "missing",
        label: t("noFolderNamed", { name: qualifier.value }),
      };
    }
    return { icon: qualifierIcon(qualifier), label, title, excluded };
  };
  const chips = parsed.qualifiers.map((q) => qualifierChip(q));
  for (const phrase of parsed.phrases) {
    chips.push({ icon: "quote", label: phrase });
  }
  if (parsed.terms.length > 0) {
    chips.push({ icon: "words", label: parsed.terms.join(" ") });
  }
  for (const part of searchExpressionParts(parsed)) {
    const { expression } = parseSearchQuery(part);
    if (expression?.op === "not" && expression.item.op === "qualifier") {
      chips.push(qualifierChip(expression.item.qualifier, true));
      continue;
    }
    const { excluded, group, label } = describeKeywordChip(part);
    chips.push({ icon: group ? "group" : "words", label, excluded });
  }
  return (
    <EffectView
      component={Query}
      props={{
        chips,
        excluded: t("excluded"),
        inline,
        label: t("label", { query }),
        query,
        className: cn(
          inline
            ? "flex min-w-0 flex-nowrap gap-1 overflow-hidden"
            : "flex max-h-[3.375rem] flex-wrap gap-1.5 overflow-hidden",
          className
        ),
      }}
    />
  );
}

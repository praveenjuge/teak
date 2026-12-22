import { useTranslations } from "@teak/i18n/react";
import {
  formatSearchQualifier,
  parseSearchQuery,
  type SearchQualifier,
  searchExpressionParts,
} from "@teak/shared";
import { Search } from "vadivam";
import type { Translations } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { filterIcons } from "../search/filterChips";
import {
  describeKeywordChip,
  describeQualifierChip,
} from "../search/searchSuggestions";

export interface SmartFolderQueryProps {
  className?: string;
  folderNames?: ReadonlySet<string>;
  inline?: boolean;
  query: string;
}

export const smartQueryIcons = { ...filterIcons, words: Search };
function qualifierIcon(q: SearchQualifier): keyof typeof smartQueryIcons {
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

interface SmartQueryChip {
  excluded?: boolean;
  icon: keyof typeof smartQueryIcons;
  label: string;
  title?: string;
}

/** What `SmartQueryChips` shows for a saved search. */
export function smartQueryProps(
  { className, folderNames, inline = false, query }: SmartFolderQueryProps,
  words: Translations["t"]
) {
  const t = words("folders.smartQuery");
  const tSearch = words("search");
  const types = words("cards.types");
  const parsed = parseSearchQuery(query);
  const qualifierChip = (
    qualifier: SearchQualifier,
    excluded = false
  ): SmartQueryChip => {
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
  const chips: SmartQueryChip[] = parsed.qualifiers.map((q) =>
    qualifierChip(q)
  );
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
  return {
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
  };
}

/** `smartQueryProps` for the search header React still draws. */
export function useSmartQueryChips(props: SmartFolderQueryProps) {
  const words = {
    "cards.types": useTranslations("cards.types"),
    "folders.smartQuery": useTranslations("folders.smartQuery"),
    search: useTranslations("search"),
  };
  return smartQueryProps(
    props,
    ((namespace: keyof typeof words) =>
      words[namespace]) as unknown as Translations["t"]
  );
}

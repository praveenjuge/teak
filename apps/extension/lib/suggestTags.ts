import { tagKey } from "@teak/shared/cards/tags";

export const MAX_TAG_SUGGESTIONS = 8;

export const suggestTags = ({
  library,
  query,
  recent,
  selected,
}: {
  library: readonly string[];
  query: string;
  recent: readonly string[];
  selected: readonly string[];
}): string[] => {
  const taken = new Set(selected.map(tagKey));
  const typed = tagKey(query);
  const suggestions: string[] = [];
  for (const tag of [...recent, ...library]) {
    const key = tagKey(tag);
    if (!key || taken.has(key) || (typed && !key.includes(typed))) {
      continue;
    }
    taken.add(key);
    suggestions.push(tag.trim());
    if (suggestions.length === MAX_TAG_SUGGESTIONS) {
      break;
    }
  }
  return suggestions;
};

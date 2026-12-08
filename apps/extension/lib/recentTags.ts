import { browser } from "wxt/browser";
import { siteStorageKey } from "./captureOwner";

export const MAX_RECENT_TAGS = 20;
export const MAX_TAG_SUGGESTIONS = 8;

export const recentTagsKey = () => siteStorageKey("teakRecentTags");

interface StoredRecentTags {
  tags: string[];
  userId: string;
}

const tagKey = (tag: string) => tag.trim().toLowerCase();

export const mergeRecentTags = (
  used: readonly string[],
  remembered: readonly string[]
): string[] => {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const tag of [...used, ...remembered]) {
    const name = tag.trim();
    if (name && !seen.has(tagKey(name))) {
      seen.add(tagKey(name));
      merged.push(name);
    }
  }
  return merged.slice(0, MAX_RECENT_TAGS);
};

export async function readRecentTags(userId: string): Promise<string[]> {
  const stored = (await browser.storage.local.get(recentTagsKey()))[
    recentTagsKey()
  ] as StoredRecentTags | undefined;
  return stored?.userId === userId && Array.isArray(stored.tags)
    ? stored.tags.filter((tag) => typeof tag === "string")
    : [];
}

export async function rememberTags(
  userId: string,
  addedOldestFirst: readonly string[]
): Promise<void> {
  if (addedOldestFirst.length === 0) {
    return;
  }
  const tags = mergeRecentTags(
    [...addedOldestFirst].reverse(),
    await readRecentTags(userId)
  );
  await browser.storage.local.set({
    [recentTagsKey()]: { tags, userId } satisfies StoredRecentTags,
  });
}

export const clearRecentTags = () =>
  browser.storage.local.remove(recentTagsKey());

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

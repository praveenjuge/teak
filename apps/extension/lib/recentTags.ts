import { Effect } from "effect";
import { browser } from "wxt/browser";
import { browserCall, readStored } from "./browserCall";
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

/** The tags this user used last, newest first; none if unreadable. */
export const readRecentTags = (userId: string): Effect.Effect<string[]> =>
  readStored(browser.storage.local, recentTagsKey()).pipe(
    Effect.map((value) => {
      const stored = value as StoredRecentTags | undefined;
      return stored?.userId === userId && Array.isArray(stored.tags)
        ? stored.tags.filter((tag) => typeof tag === "string")
        : [];
    }),
    Effect.orElseSucceed((): string[] => [])
  );

/** Puts the tags just added (oldest first) at the front of this user's list. */
export const rememberTags = Effect.fn("recentTags.remember")(function* (
  userId: string,
  addedOldestFirst: readonly string[]
) {
  if (addedOldestFirst.length === 0) {
    return;
  }
  const tags = mergeRecentTags(
    [...addedOldestFirst].reverse(),
    yield* readRecentTags(userId)
  );
  yield* browserCall("storage.set", () =>
    browser.storage.local.set({
      [recentTagsKey()]: { tags, userId } satisfies StoredRecentTags,
    })
  );
});

export const clearRecentTags = Effect.suspend(() =>
  browserCall("storage.remove", () =>
    browser.storage.local.remove(recentTagsKey())
  )
);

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

import { Option } from "effect";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";

/**
 * The composer's unsaved note, kept in this browser per account so a reload
 * or a closed tab doesn't lose it. Storage can be missing or full (a private
 * window, blocked site data, a huge note): reads then come back empty and
 * writes say they failed, so the composer can warn before the tab closes.
 */

const KEY_PREFIX = "teak:composer-draft:";

export const composerDraftKey = (accountId: string) =>
  `${KEY_PREFIX}${accountId}`;

const draftOf = (accountId: string) =>
  storedKey("local", composerDraftKey(accountId), Text);

export function readComposerDraft(accountId: string): string {
  return Option.getOrElse(readNow(draftOf(accountId)), () => "");
}

/** Stores the draft, or clears it once it holds no text. True when kept. */
export function storeComposerDraft(
  accountId: string,
  content: string
): boolean {
  return content.trim()
    ? writeNow(draftOf(accountId), content)
    : removeNow(draftOf(accountId));
}

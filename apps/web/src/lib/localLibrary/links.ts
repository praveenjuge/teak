import type { ClientCard } from "../cardTypes";

const sameFile = (kept: string, next: string) => {
  if (kept === next || !URL.canParse(kept) || !URL.canParse(next)) {
    return false;
  }
  const a = new URL(kept);
  const b = new URL(next);
  return a.origin === b.origin && a.pathname === b.pathname;
};

/**
 * `next` with the links of `kept` wherever only their signature changed, and
 * whether any were kept: a card read again for a favorite or a tag keeps
 * the image links its tile already loaded, so the image isn't fetched again.
 */
export const keepSignedLinks = <T>(
  kept: T,
  next: T,
  stays: (kept: string, next: string) => boolean = () => true,
  depth = 0
): { value: T; keptAny: boolean } => {
  if (typeof kept === "string" && typeof next === "string") {
    return sameFile(kept, next) && stays(kept, next)
      ? { value: kept, keptAny: true }
      : { value: next, keptAny: false };
  }
  if (
    depth > 4 ||
    !kept ||
    !next ||
    typeof kept !== "object" ||
    typeof next !== "object" ||
    Array.isArray(kept) !== Array.isArray(next)
  ) {
    return { value: next, keptAny: false };
  }
  let keptAny = false;
  const from = kept as Record<string, unknown>;
  const merge = (key: string, value: unknown) => {
    const merged = keepSignedLinks(from[key], value, stays, depth + 1);
    keptAny ||= merged.keptAny;
    return merged.value;
  };
  const value = Array.isArray(next)
    ? next.map((item, index) => merge(String(index), item))
    : Object.fromEntries(
        Object.entries(next as Record<string, unknown>).map(([key, item]) => [
          key,
          merge(key, item),
        ])
      );
  return { value: value as T, keptAny };
};

const expiryOf = (link: string) =>
  Number(new URL(link).searchParams.get("exp"));

/** `next` with the links of `shown` that last as long or longer. */
export const keepNewestLinks = (
  shown: ClientCard | undefined,
  next: ClientCard
): ClientCard => {
  const { keptAny, value } = keepSignedLinks(
    shown ?? next,
    next,
    (kept, other) => expiryOf(kept) >= expiryOf(other)
  );
  return keptAny ? value : next;
};

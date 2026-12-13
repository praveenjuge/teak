export function getAdjacentCardIds(
  ids: readonly string[],
  currentId: string | null
): { next?: string; previous?: string } {
  const index = currentId ? ids.indexOf(currentId) : -1;
  if (index === -1) {
    return {};
  }
  return {
    previous: index > 0 ? ids[index - 1] : undefined,
    next: index < ids.length - 1 ? ids[index + 1] : undefined,
  };
}

export function getAdjacentCardIdsKeepingPlace(
  ids: readonly string[],
  lastIds: readonly string[] | undefined,
  currentId: string | null
): { next?: string; previous?: string } {
  if (!(currentId && lastIds) || ids.includes(currentId)) {
    return getAdjacentCardIds(ids, currentId);
  }
  const index = lastIds.indexOf(currentId);
  if (index === -1) {
    return {};
  }
  const present = new Set(ids);
  return {
    previous: lastIds.slice(0, index).findLast((id) => present.has(id)),
    next: lastIds.slice(index + 1).find((id) => present.has(id)),
  };
}

export function nearestRemainingCardIds(
  previous: readonly string[],
  current: readonly string[],
  cardId: string
): string[] {
  const index = previous.indexOf(cardId);
  if (index < 0) {
    return [];
  }
  const remaining = new Set(current);
  return [
    ...previous.slice(index + 1),
    ...previous.slice(0, index).reverse(),
  ].filter((id) => remaining.has(id));
}

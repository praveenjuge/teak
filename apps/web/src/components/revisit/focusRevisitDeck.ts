/**
 * Moves focus to the open revisit deck, if there is one. Its own module, so
 * the library screen can return focus to the deck without loading it.
 */
export function focusRevisitDeck(): boolean {
  const deck = document.querySelector<HTMLElement>("[data-revisit-deck]");
  deck?.focus({ preventScroll: true });
  return deck !== null;
}

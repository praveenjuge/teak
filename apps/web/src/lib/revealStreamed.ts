/** React's own queue of streamed pieces, and what puts them in the page. */
interface StreamedPieces {
  $RB?: Element[];
  $RV?: (queue: Element[]) => void;
}

/**
 * Puts what the server streamed in its place now. React holds a streamed
 * piece back, hidden, for up to 300 ms, so that several show at once. A page
 * that starts to hydrate before then draws the piece again from nothing: the
 * page is in the document twice for a moment, and the server's HTML is lost.
 */
export const revealStreamed = (page: object = window) => {
  const { $RB: queue, $RV: reveal } = page as StreamedPieces;
  if (queue && queue.length > 0 && typeof reveal === "function") {
    // Empties the queue, so the reveal React has set for later does nothing.
    reveal(queue);
  }
};

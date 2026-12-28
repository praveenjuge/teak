/**
 * The title a card has of its own: one the person typed, else its link
 * preview's, else the page's. No Markdown parsing, so the web app's first
 * load can name link cards without the parser.
 */
export const cardOwnTitle = (card: {
  metadataTitle?: string | null;
  metadataTitleEdited?: boolean;
  previewTitle?: string | null;
}): string | undefined =>
  (card.metadataTitleEdited ? card.metadataTitle : undefined) ||
  card.previewTitle ||
  card.metadataTitle ||
  undefined;

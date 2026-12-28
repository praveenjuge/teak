import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { appUrlOn } from "@teak/shared/web/webRoutes";

export const OPEN_CARD_PATH = "/open";

export interface OpenableCard {
  archive?: unknown;
  id: string;
  isDeleted?: boolean;
  type?: string;
  url?: string | null;
}

export const openCardPath = (cardId: string) =>
  `${OPEN_CARD_PATH}/${encodeURIComponent(cardId)}`;

export const opensThroughLinkCheck = (card: OpenableCard): boolean =>
  card.type === "link" &&
  Boolean(card.archive) &&
  !card.isDeleted &&
  sanitizeExternalUrl(card.url) !== undefined;

export const cardLinkTarget = (
  card: OpenableCard,
  appBase: string
): string | null => {
  if (opensThroughLinkCheck(card)) {
    return `${appBase}${openCardPath(card.id)}`;
  }
  return sanitizeExternalUrl(card.url) ?? null;
};

type OpenWindow = (url: string, target: string, features: string) => unknown;

interface OpenOptions {
  /** The app's own URL, origin plus /app. */
  appBase?: string;
  open?: OpenWindow;
}

const browserAppBase = () =>
  typeof window === "undefined" ? "" : appUrlOn(window.location.origin);

const browserOpen: OpenWindow = (url, target, features) =>
  window.open(url, target, features);

export const openCardLink = (
  card: OpenableCard,
  { appBase = browserAppBase(), open = browserOpen }: OpenOptions = {}
): boolean => {
  const target = cardLinkTarget(card, appBase);
  if (!target) {
    return false;
  }
  open(
    target,
    "_blank",
    opensThroughLinkCheck(card) ? "noopener" : "noopener,noreferrer"
  );
  return true;
};

interface LinkClick {
  altKey: boolean;
  button: number;
  defaultPrevented: boolean;
  preventDefault: () => void;
  shiftKey: boolean;
}

/**
 * The `onClick` for an anchor whose `href` is the card's real address. A
 * primary click or a ⌘/Ctrl-click on a link with an archived copy opens
 * `/open` instead. Middle-click, Shift and Alt clicks, and "Copy link
 * address" keep the original, because the anchor keeps its `href`.
 */
export const handleCardLinkClick = (
  event: LinkClick,
  card: OpenableCard,
  options?: OpenOptions
): void => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.shiftKey ||
    !opensThroughLinkCheck(card)
  ) {
    return;
  }
  event.preventDefault();
  openCardLink(card, options);
};

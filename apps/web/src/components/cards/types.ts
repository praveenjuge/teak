import type { CardActionId } from "../../lib/cardActions";
import type { ClientCard } from "../../lib/cardTypes";

export type ScrubMetadata = NonNullable<ClientCard["videoScrub"]>;
export type WaveformMetadata = NonNullable<ClientCard["audioWaveform"]>;

export type CardWithUrls = Omit<Partial<ClientCard>, "id"> & { id: string };

/** Where a card was on screen when it was opened, in viewport pixels. */
export interface CardOpenOrigin {
  x: number;
  y: number;
}

export interface CardProps {
  /**
   * The card actions this surface offers, every grid action unless it says
   * otherwise. Each shows in the card's menu when the card can take it.
   */
  actions?: ReadonlySet<CardActionId>;
  card: CardWithUrls;
  isPriority?: boolean;
  isSelected?: boolean;
  isSelectionMode?: boolean;
  isTabStop?: boolean;
  nativeDrag?: boolean;
  onAction?: (action: CardActionId, card: CardWithUrls) => void;
  onClick?: (card: CardWithUrls, origin?: CardOpenOrigin) => void;
  onEditFolders?: (cardId: string) => void;
  onEditLink?: (cardId: string) => void;
  onRemoveFromFolder?: (cardId: string) => void;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isOptimisticCard(cardId: string): boolean {
  return UUID_REGEX.test(cardId);
}

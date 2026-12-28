import type { TeakTranslator } from "@teak/shared/i18n";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { US_ENGLISH_LOCALE } from "@/lib/englishTranslators";
import type { Translations } from "@/lib/i18n";
import {
  type ClientCard,
  cardTitle,
  hasEditableText,
  isFileCardType,
} from "../../lib/cardTypes";
import type { LinkTitleTranslator } from "../../lib/linkTitle";
import {
  type CardTypesTranslator,
  cardTypeLabel,
} from "../cards/cardTypeLabel";

export type CardHeadingTranslator = TeakTranslator<"cardModal.heading">;

interface HeadingSource {
  fileName?: string | null;
  linkPreviewStatus?: string | null;
  linkPreviewTitle?: string | null;
  metadataTitle?: string | null;
  metadataTitleEdited?: boolean;
  type?: string;
  url?: string | null;
}

export function getCardHeading(
  card: HeadingSource,
  {
    link,
    t,
    types,
  }: {
    link: LinkTitleTranslator;
    t: CardHeadingTranslator;
    types: CardTypesTranslator;
  }
): {
  editable: boolean;
  title: string;
} {
  const typeLabel = cardTypeLabel(card.type, types);
  if (card.type === "link") {
    return { editable: true, title: cardTitle(card, link) };
  }
  if (isFileCardType(card.type)) {
    return { editable: false, title: cardTitle(card, link) || typeLabel };
  }
  return {
    editable: false,
    title: card.type === "text" ? t("note") : typeLabel,
  };
}

export function formatAddedDate(
  timestamp: number,
  now: number,
  {
    locale = US_ENGLISH_LOCALE,
    t,
  }: { locale?: string; t: CardHeadingTranslator }
): string {
  const saved = new Date(timestamp);
  const today = new Date(now);
  const startOfToday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate()
  ).getTime();
  const startOfYesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1
  ).getTime();
  const time = saved.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (timestamp >= startOfToday) {
    return t("addedToday", { time });
  }
  if (timestamp >= startOfYesterday) {
    return t("addedYesterday", { time });
  }
  return t("addedOn", {
    time,
    date: saved.toLocaleDateString(locale, {
      month: "short",
      day: "numeric",
      ...(saved.getFullYear() === today.getFullYear()
        ? {}
        : { year: "numeric" }),
    }),
  });
}

/** Everything the dialog's header says about a card. */
export function describeCard(
  card: ClientCard,
  /** The title as edited, or null while it is the card's own. */
  editedTitle: string | null,
  { intl, t }: Translations
) {
  const types = t("cards.types");
  const heading = getCardHeading(card, {
    link: t("lib.linkTitle"),
    t: t("cardModal.heading"),
    types,
  });
  const type = cardTypeLabel(card.type, types);
  return {
    added: formatAddedDate(card.createdAt, Date.now(), {
      locale: intl ?? US_ENGLISH_LOCALE,
      t: t("cardModal.heading"),
    }),
    editable: heading.editable && !card.isDeleted,
    hostname: card.type === "link" ? urlHostForDisplay(card.url) : undefined,
    // A note shows its date in the sidebar's top line instead of a title.
    showTitle:
      (heading.editable || heading.title !== type) &&
      !hasEditableText(card.type),
    title: heading.title,
    titleValue:
      editedTitle === (card.metadataTitle ?? null)
        ? heading.title
        : (editedTitle ?? ""),
    type,
  };
}

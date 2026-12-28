import type { TeakTranslator } from "@teak/shared/i18n";
import { cardOwnTitle } from "@teak/shared/cards/cardOwnTitle";
import { englishTranslator } from "./englishTranslators";

export type LinkTitleTranslator = TeakTranslator<"lib.linkTitle">;

const englishLinkTitle: LinkTitleTranslator =
  englishTranslator("lib.linkTitle");

export function resolveLinkTitle(
  card: {
    metadataTitle?: string | null;
    metadataTitleEdited?: boolean;
    previewTitle?: string | null;
    url?: string | null;
  },
  t: LinkTitleTranslator = englishLinkTitle
): string {
  return cardOwnTitle(card) || card.url || t("fallback");
}

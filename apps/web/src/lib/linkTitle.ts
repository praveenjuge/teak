import type { TeakTranslator } from "@teak/i18n";
import { cardOwnTitle } from "@teak/shared/cardTitle";
import { englishTranslator } from "./englishTranslators";

export type LinkTitleTranslator = TeakTranslator<"lib.linkTitle">;

const englishLinkTitle: LinkTitleTranslator =
  englishTranslator("lib.linkTitle");

export function resolveLinkTitle(
  card: {
    metadataTitle?: string;
    metadataTitleEdited?: boolean;
    previewTitle?: string;
    url?: string;
  },
  t: LinkTitleTranslator = englishLinkTitle
): string {
  return cardOwnTitle(card) || card.url || t("fallback");
}

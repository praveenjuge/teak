import type { TeakTranslator } from "@teak/shared/i18n";
import { isCardType } from "@teak/shared/constants";

export type CardTypesTranslator = TeakTranslator<"cards.types">;

export function cardTypeLabel(
  type: string | undefined,
  t: CardTypesTranslator
): string {
  return type && isCardType(type) ? t(type) : t("card");
}

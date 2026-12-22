import { englishMessages } from "@teak/i18n";
import { makeTranslations } from "@/lib/i18n";

/** English, for a scene's `shared(I18n, …)`. */
export const english = makeTranslations({
  locale: "en",
  messages: englishMessages,
});

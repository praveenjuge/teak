import { isSupportedLocale } from "@teak/i18n/locales";
import { z } from "zod";
import { writeLocale } from "../vault/locale";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { refuse } from "../writes/context";

// The account's display preferences (`settings/preferences.ts`): the UI
// language, kept in `vault_meta` (src/backend/vault/locale.ts).

export const SETTINGS_APP_WRITES: AppWrites = {
  "settings/preferences:setLocale": appWrite(
    z.strictObject({ locale: z.string() }),
    (ctx, { locale }) => {
      if (!isSupportedLocale(locale)) {
        throw refuse("UNSUPPORTED_LOCALE", "That language isn't available.");
      }
      writeLocale(ctx.vault, locale);
      return { locale };
    }
  ),
};

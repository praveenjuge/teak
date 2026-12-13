import { isSupportedLocale } from "@teak/i18n/locales";
import { Schema } from "effect";
import { writeLocale } from "../vault/locale";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { refuse } from "../writes/context";

export const SETTINGS_APP_WRITES: AppWrites = {
  "settings/preferences:setLocale": appWrite(
    Schema.Struct({ locale: Schema.String }),
    (ctx, { locale }) => {
      if (!isSupportedLocale(locale)) {
        throw refuse("UNSUPPORTED_LOCALE", "That language isn't available.");
      }
      writeLocale(ctx.vault, locale);
      return { locale };
    }
  ),
};

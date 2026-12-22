import { isSupportedLocale } from "@teak/i18n/locales";
import { Effect, Schema } from "effect";
import { writeLocale } from "../vault/locale";
import { type AppWrites, appWrite } from "../writes/appWrite";
import { refuse } from "../writes/context";

export const SETTINGS_APP_WRITES: AppWrites = {
  "settings/preferences:setLocale": appWrite(
    Schema.Struct({ locale: Schema.String }),
    Effect.fnUntraced(function* (ctx, { locale }) {
      if (!isSupportedLocale(locale)) {
        return yield* Effect.fail(
          refuse("UNSUPPORTED_LOCALE", "That language isn't available.")
        );
      }
      yield* writeLocale(ctx.vault, locale);
      return { locale };
    })
  ),
};

import { isSupportedLocale } from "@teak/i18n/locales";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { userPreferences } from "../../vault/schema";
import { type AppWrites, appWrite } from "../appWrite";
import { refuse } from "../context";

// The account's display preferences (`settings/preferences.ts`): the UI
// language, one `userPreferences` row in the vault.

interface PreferencesDoc {
  _id: string;
  locale: string;
}

export const SETTINGS_APP_WRITES: AppWrites = {
  "settings/preferences:setLocale": appWrite(
    z.strictObject({ locale: z.string() }),
    (ctx, { locale }) => {
      if (!isSupportedLocale(locale)) {
        throw refuse("UNSUPPORTED_LOCALE", "That language isn't available.");
      }
      const rows = ctx.docs.decode<PreferencesDoc>(
        userPreferences,
        ctx.docs
          .select(userPreferences)
          .where(eq(userPreferences.userId, ctx.teakUserId))
          .limit(2)
          .values()
      );
      if (rows.length > 1) {
        throw new Error("unique() query returned more than one result");
      }
      const [existing] = rows;
      if (existing) {
        if (existing.locale !== locale) {
          ctx.docs.patch(userPreferences, existing._id, {
            locale,
            updatedAt: ctx.now,
          });
        }
      } else {
        ctx.docs.insert(userPreferences, {
          userId: ctx.teakUserId,
          locale,
          updatedAt: ctx.now,
        });
      }
      return { locale };
    }
  ),
};

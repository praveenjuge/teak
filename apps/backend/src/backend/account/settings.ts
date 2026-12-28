import { isSupportedLocale } from "@teak/shared/i18n/locales";
import { Effect } from "effect";
import { writeLocale } from "../vault/locale";
import { refuse, type WriteContext } from "../writes/context";

export const setLocale = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { locale }: { locale: string }
) {
  if (!isSupportedLocale(locale)) {
    return yield* Effect.fail(
      refuse("UNSUPPORTED_LOCALE", "That language isn't available.")
    );
  }
  yield* writeLocale(ctx.vault, locale);
  return { locale };
});

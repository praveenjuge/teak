import { useRouter } from "@tanstack/react-router";
import {
  createTeakTranslator,
  isSupportedLocale,
  type Locale,
  loadMessages,
  type UiLocale,
  withEnglishFallback,
} from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { useLocaleSwitch } from "@/components/providers/LocaleProvider";
import { toast } from "@/components/ui/toast";
import { TOAST_IDS, UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { setPostHogPersonProperties } from "@/lib/posthog-client";
import { fire } from "@/lib/scoped";

const languageToastId = (count: number) => `${TOAST_IDS.language}-${count}`;

export interface LanguageSetting {
  locale: UiLocale;
  onChange: (next: Locale) => void;
  pending: boolean;
}

export function useLanguageSetting(): LanguageSetting | null {
  const localeSwitch = useLocaleSwitch();
  const t = useTranslations("settings.language");
  const setLocale = useMutation(v1Mutation("updateMe")).run;
  const router = useRouter();
  const [pending, setPending] = useState(false);
  // Undo dismisses its own toast, so each change gets a fresh id; reusing
  // the dismissed one would hide the confirmation.
  const toastCount = useRef(0);

  const change = useCallback(
    (next: Locale, from: UiLocale): Effect.Effect<void> => {
      if (!localeSwitch || next === from) {
        return Effect.void;
      }
      const switchTo = (locale: Locale | UiLocale) =>
        Effect.tryPromise({
          try: () => localeSwitch.switchLocale(locale as Locale),
          catch: (error) => error,
        });
      const switched = Effect.suspend(() => {
        setPending(true);
        return switchTo(next);
      }).pipe(
        Effect.andThen(setLocale({ body: { locale: next } })),
        Effect.as(true),
        Effect.catch(() =>
          switchTo(from).pipe(
            Effect.ignore,
            Effect.andThen(
              Effect.sync(() => {
                // `t` still speaks the language the person came from.
                toast.error(t("changeFailed"), { id: TOAST_IDS.language });
                return false;
              })
            )
          )
        ),
        Effect.ensuring(Effect.sync(() => setPending(false)))
      );
      return Effect.gen(function* () {
        if (!(yield* switched)) {
          return;
        }
        router.invalidate();
        captureEvent("locale_changed", { from, to: next });
        setPostHogPersonProperties({ locale: next });
        // Said in the new language, which this render's `t` doesn't speak yet.
        const messages = yield* Effect.tryPromise({
          try: () => loadMessages(next),
          catch: (error) => error,
        });
        const tNext = createTeakTranslator(next, withEnglishFallback(messages));
        const undoTo = isSupportedLocale(from) ? from : null;
        toast.dismiss(languageToastId(toastCount.current));
        toastCount.current += 1;
        toast.success(tNext("settings.language.changed"), {
          id: languageToastId(toastCount.current),
          duration: UNDO_TOAST_DURATION_MS,
          action: undoTo
            ? {
                label: tNext("common.undo"),
                onClick: () => fire(change(undoTo, next)),
              }
            : undefined,
        });
      }).pipe(Effect.ignore);
    },
    [localeSwitch, router, setLocale, t]
  );

  if (!localeSwitch) {
    return null;
  }
  return {
    locale: localeSwitch.locale,
    onChange: (next) => fire(change(next, localeSwitch.locale)),
    pending,
  };
}

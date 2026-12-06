import { useMutation } from "@tanstack/react-query";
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
import { api } from "@teak/shared/appApi";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { useLocaleSwitch } from "@/components/providers/LocaleProvider";
import { TOAST_IDS, UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { appMutation } from "@/lib/appQueries";
import { setPostHogPersonProperties } from "@/lib/posthog-client";

const languageToastId = (count: number) => `${TOAST_IDS.language}-${count}`;

export interface LanguageSetting {
  locale: UiLocale;
  onChange: (next: Locale) => void;
  pending: boolean;
}

export function useLanguageSetting(): LanguageSetting | null {
  const localeSwitch = useLocaleSwitch();
  const t = useTranslations("settings.language");
  const setLocale = useMutation(
    appMutation(api.settings.preferences.setLocale)
  ).mutateAsync;
  const router = useRouter();
  const [pending, setPending] = useState(false);
  // Undo dismisses its own toast, so each change gets a fresh id; reusing
  // the dismissed one would hide the confirmation.
  const toastCount = useRef(0);

  const change = useCallback(
    async (next: Locale, from: UiLocale) => {
      if (!localeSwitch || next === from) {
        return;
      }
      setPending(true);
      try {
        await localeSwitch.switchLocale(next);
        await setLocale({ locale: next });
      } catch {
        await localeSwitch.switchLocale(from).catch(() => undefined);
        // `t` still speaks the language the person came from.
        toast.error(t("changeFailed"), { id: TOAST_IDS.language });
        return;
      } finally {
        setPending(false);
      }
      router.invalidate();
      captureEvent("locale_changed", { from, to: next });
      setPostHogPersonProperties({ locale: next });
      // Said in the new language, which this render's `t` doesn't speak yet.
      const tNext = createTeakTranslator(
        next,
        withEnglishFallback(await loadMessages(next))
      );
      const undoTo = isSupportedLocale(from) ? from : null;
      toast.dismiss(languageToastId(toastCount.current));
      toastCount.current += 1;
      toast.success(tNext("settings.language.changed"), {
        id: languageToastId(toastCount.current),
        duration: UNDO_TOAST_DURATION_MS,
        action: undoTo
          ? {
              label: tNext("common.undo"),
              onClick: () => {
                change(undoTo, next).catch(() => undefined);
              },
            }
          : undefined,
      });
    },
    [localeSwitch, router, setLocale, t]
  );

  if (!localeSwitch) {
    return null;
  }
  return {
    locale: localeSwitch.locale,
    onChange: (next) => {
      change(next, localeSwitch.locale).catch(() => undefined);
    },
    pending,
  };
}

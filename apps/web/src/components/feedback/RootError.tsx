import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { CookieLocaleProvider } from "@/components/providers/CookieLocaleProvider";
import { StatusScreen } from "@/components/StatusScreen";
import { useScoped } from "@/lib/scoped";

function RootErrorScreen({ retry }: { retry: () => void }) {
  const t = useTranslations();
  return (
    <StatusScreen
      action={t("common.tryAgain")}
      message={t("app.globalError.message")}
      onAction={retry}
    />
  );
}

/**
 * The whole page failed: the root route's error screen. It reports the
 * error, and Try again re-runs the loaders that failed.
 */
export function RootError({ error }: ErrorComponentProps) {
  const router = useRouter();
  useScoped(
    () =>
      Effect.sync(() => {
        captureClientException(error);
      }),
    [error]
  );
  return (
    <CookieLocaleProvider>
      {/* Invalidating re-runs the loaders that failed and gives every match
          a new identity, which resets the error boundaries keyed on them; a
          reset alone would show the same failed load again. */}
      <RootErrorScreen retry={() => router.invalidate()} />
    </CookieLocaleProvider>
  );
}

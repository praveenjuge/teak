import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { CookieLocaleProvider } from "@/components/providers/LocaleProvider";
import { StatusScreen } from "@/components/StatusScreen";
import { EffectView } from "@/components/ui/EffectView";
import { useScoped } from "@/lib/scoped";

function RootErrorScreen({ retry }: { retry: () => void }) {
  const t = useTranslations();
  return (
    <EffectView
      component={StatusScreen}
      onEmit={retry}
      props={{
        action: t("common.tryAgain"),
        message: t("app.globalError.message"),
        role: "alert",
        secondary: null,
      }}
    />
  );
}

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

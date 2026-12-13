import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { SidebarToggle } from "@/components/sidebar/SidebarToggle";
import { Button } from "@/components/ui/button";
import { useScoped } from "@/lib/scoped";
import { reloadingForStaleChunk } from "@/lib/staleChunkReload";

export function PageErrorScreen({
  boundary,
  error,
  withSidebarToggle = true,
}: {
  boundary: string;
  error: Error;
  withSidebarToggle?: boolean;
}) {
  const t = useTranslations();
  const reloading = reloadingForStaleChunk();
  useScoped(
    () =>
      Effect.sync(() => {
        if (!reloading) {
          captureClientException(error, { "ui.boundary": boundary });
        }
      }),
    [boundary, error, reloading]
  );
  if (reloading) {
    return null;
  }
  return (
    <>
      {withSidebarToggle ? (
        <div className="flex h-12 items-center md:hidden">
          <SidebarToggle className="-ml-2" />
        </div>
      ) : null}
      <div
        className="flex flex-col items-center gap-4 py-24 text-center"
        role="alert"
      >
        <p className="text-muted-foreground text-balance">
          {t("app.globalError.message")}
        </p>
        <Button
          // A retry would read the same failed queries from the cache; a
          // reload asks the server again.
          onClick={() => {
            window.location.reload();
          }}
          variant="outline"
        >
          {t("common.tryAgain")}
        </Button>
      </div>
    </>
  );
}

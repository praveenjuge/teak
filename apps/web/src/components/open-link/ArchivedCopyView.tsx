import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { useState } from "react";
import { Archive, Ellipsis } from "vadivam-react";
import { AppLink } from "@/components/AppLink";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cardHref } from "@/lib/libraryUrl";
import { useScoped } from "@/lib/scoped";

/**
 * The archived page never runs in Teak's origin: it loads from the files host
 * in a sandbox with no scripts and an opaque origin. Popups may leave it, so
 * its links open in a new tab outside the sandbox.
 */
export const ARCHIVE_FRAME_SANDBOX =
  "allow-popups allow-popups-to-escape-sandbox";

export interface ArchivedCopy {
  archiveUrl?: string;
  capturedAt: number;
  cardId: string;
  host: string;
  url: string;
}

export function ArchivedCopyBar({
  capturedAt,
  cardId,
  host,
  url,
}: Omit<ArchivedCopy, "archiveUrl">) {
  const t = useTranslations("screens.openLink");
  const locale = useIntlLocale();
  const date = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(capturedAt);
  const detail = t("noLongerAvailable", { date, host });
  return (
    <header className="bg-background sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b px-3">
      <Archive
        aria-hidden="true"
        className="text-muted-foreground size-4 shrink-0"
      />
      <h1 className="shrink-0">
        <Badge variant="secondary">{t("archivedCopy")}</Badge>
      </h1>
      <p
        className="text-muted-foreground min-w-0 flex-1 truncate text-sm"
        title={detail}
      >
        <span className="hidden sm:inline">{detail}</span>
        <span className="sm:hidden">{t("noLongerAvailableShort")}</span>
      </p>
      <div className="hidden shrink-0 items-center gap-1 sm:flex">
        <Button
          render={
            <a href={url} rel="noopener noreferrer">
              {t("tryOriginal")}
            </a>
          }
          size="sm"
          variant="ghost"
        />
        <Button
          render={<AppLink href={cardHref(cardId)}>{t("openInTeak")}</AppLink>}
          size="sm"
          variant="outline"
        />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("moreActions")}
              className="size-8 shrink-0 sm:hidden"
              size="icon"
              variant="ghost"
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            render={
              <a href={url} rel="noopener noreferrer">
                {t("tryOriginal")}
              </a>
            }
          />
          <DropdownMenuItem
            render={
              <AppLink href={cardHref(cardId)}>{t("openInTeak")}</AppLink>
            }
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

export function ArchiveFrame({ host, src }: { host: string; src: string }) {
  const t = useTranslations("screens.openLink");
  return (
    <div className="min-h-0 flex-1 bg-white">
      <iframe
        className="block size-full border-0 bg-white"
        referrerPolicy="no-referrer"
        sandbox={ARCHIVE_FRAME_SANDBOX}
        src={src}
        title={t("frameTitle", { host })}
      />
    </div>
  );
}

export function ArchiveMissing({ url }: { url: string }) {
  const t = useTranslations("screens.openLink");
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center">
      <p className="text-sm">{t("archiveMissing")}</p>
      <a
        className="text-muted-foreground hover:text-foreground text-sm underline-offset-4 hover:underline"
        href={url}
        rel="noopener noreferrer"
      >
        {t("tryOriginal")}
      </a>
    </div>
  );
}

type FrameStatus = "loading" | "ready" | "missing";

export function ArchivedCopyView(copy: ArchivedCopy) {
  const { archiveUrl, host, url } = copy;
  const [status, setStatus] = useState<FrameStatus>(
    archiveUrl ? "loading" : "missing"
  );

  useScoped(
    () =>
      archiveUrl
        ? // A cross-origin frame can't say it failed, so ask first.
          HttpClient.head(archiveUrl).pipe(
            Effect.map((response) =>
              response.status >= 200 && response.status < 300
                ? "ready"
                : "missing"
            ),
            Effect.orElseSucceed(() => "missing" as const),
            Effect.flatMap((status) => Effect.sync(() => setStatus(status))),
            Effect.provide(FetchHttpClient.layer),
            // No `traceparent`: the files host answers a plain HEAD, and a
            // custom header would make it a CORS preflight it refuses.
            Effect.provideService(HttpClient.TracerPropagationEnabled, false),
            Effect.forkScoped
          )
        : Effect.sync(() => setStatus("missing")),
    [archiveUrl]
  );

  let body = <div className="min-h-0 flex-1 bg-white" />;
  if (status === "ready" && archiveUrl) {
    body = <ArchiveFrame host={host} src={archiveUrl} />;
  } else if (status === "missing") {
    body = <ArchiveMissing url={url} />;
  }
  return (
    <div className="bg-background flex h-dvh flex-col">
      <ArchivedCopyBar {...copy} />
      {body}
    </div>
  );
}

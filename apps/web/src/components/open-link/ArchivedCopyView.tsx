import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { useState } from "react";
import { Archive, Ellipsis } from "vadivam";
import { badgeVariants } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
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

const Toggle = Schema.TaggedStruct("Toggle", { open: Schema.Boolean });
const Bar = Html.component({
  name: "ArchiveBar",
  props: Schema.Struct({
    title: Schema.String,
    detail: Schema.String,
    short: Schema.String,
    original: Schema.String,
    card: Schema.String,
    more: Schema.String,
    url: Schema.String,
    href: Schema.String,
  }),
  model: Schema.Boolean,
  message: Toggle,
}).make({
  init: () => false,
  update: (_, message) => message.open,
  view: (h, open) => {
    const p = h.props;
    const links = [
      { value: "original", label: p.original, href: p.url },
      { value: "card", label: p.card, href: p.href },
    ];
    const link = (href: string) =>
      h.a.attrs({ href, rel: "noopener noreferrer" });
    const menu = Menu(h, {
      props: { open, items: links, align: "end", sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => Toggle.make({ open: true }),
        RequestedClose: () => Toggle.make({ open: false }),
        Picked: () => undefined,
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) =>
        h.div.class("shrink-0 sm:hidden").children(
          m
            .trigger({
              element: h.button
                .attrs({ type: "button", "aria-label": p.more })
                .class(
                  buttonVariants({
                    size: "icon",
                    variant: "ghost",
                    className: "size-8",
                  })
                ),
            })
            .children(Icon(h, Ellipsis, { class: "size-4" })),
          m
            .positioner(
              h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
            )
            .children(
              m
                .popup(
                  h.div.class(
                    "bg-popover text-popover-foreground rounded-xl border p-1 shadow-md outline-none"
                  )
                )
                .children(
                  links.map(({ value, label, href }) =>
                    m
                      .linkItem({
                        value,
                        element: link(href).class(
                          "data-highlighted:bg-accent flex items-center rounded-md px-2 py-1.5 text-sm outline-none"
                        ),
                      })
                      .children(label)
                  )
                )
            )
        ),
    });
    return h.header
      .class(
        "bg-background sticky top-0 z-10 flex h-11 shrink-0 items-center gap-2 border-b px-3"
      )
      .children(
        Icon(h, Archive, { class: "text-muted-foreground size-4 shrink-0" }),
        h.h1.class("shrink-0").children(
          h.span
            .attr("data-slot", "badge")
            .class(badgeVariants({ variant: "secondary" }))
            .children(p.title)
        ),
        h.p
          .attr("title", p.detail)
          .class("text-muted-foreground min-w-0 flex-1 truncate text-sm")
          .children(
            h.span.class("hidden sm:inline").children(p.detail),
            h.span.class("sm:hidden").children(p.short)
          ),
        h.div.class("hidden shrink-0 items-center gap-1 sm:flex").children(
          links.map(({ value, label, href }) =>
            link(href)
              .class(
                buttonVariants({
                  size: "sm",
                  variant: value === "card" ? "outline" : "ghost",
                })
              )
              .children(label)
          )
        ),
        menu
      );
  },
});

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
    <EffectView
      component={Bar}
      props={{
        title: t("archivedCopy"),
        detail,
        short: t("noLongerAvailableShort"),
        original: t("tryOriginal"),
        card: t("openInTeak"),
        more: t("moreActions"),
        url,
        href: APP_BASE_PATH + cardHref(cardId),
      }}
    />
  );
}

const Frame = Html.component({
  name: "ArchiveFrame",
  props: Schema.Struct({ title: Schema.String, src: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.class("min-h-0 flex-1 bg-white").children(
      h.iframe.class("block size-full border-0 bg-white").attrs({
        referrerpolicy: "no-referrer",
        sandbox: ARCHIVE_FRAME_SANDBOX,
        title: h.props.title,
        src: h.props.src,
      })
    ),
});
export function ArchiveFrame({ host, src }: { host: string; src: string }) {
  const t = useTranslations("screens.openLink");
  return (
    <EffectView
      component={Frame}
      props={{ src, title: t("frameTitle", { host }) }}
    />
  );
}

const Missing = Html.component({
  name: "ArchiveMissing",
  props: Schema.Struct({
    url: Schema.String,
    text: Schema.String,
    label: Schema.String,
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .class(
        "flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center"
      )
      .children(
        h.p.class("text-sm").children(h.props.text),
        h.a
          .attrs({ href: h.props.url, rel: "noopener noreferrer" })
          .class(
            "text-muted-foreground hover:text-foreground text-sm underline-offset-4 hover:underline"
          )
          .children(h.props.label)
      ),
});
export function ArchiveMissing({ url }: { url: string }) {
  const t = useTranslations("screens.openLink");
  return (
    <EffectView
      component={Missing}
      props={{ url, text: t("archiveMissing"), label: t("tryOriginal") }}
    />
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

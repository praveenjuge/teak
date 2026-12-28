import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import * as Command from "effect/ui/Command";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { Archive, Ellipsis } from "vadivam";
import { badgeVariants } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import { cardHref } from "@/lib/libraryUrl";

/**
 * The archived page never runs in Teak's origin: it loads from the files host
 * in a sandbox with no scripts and an opaque origin. Popups may leave it, so
 * its links open in a new tab outside the sandbox.
 */
export const ARCHIVE_FRAME_SANDBOX =
  "allow-popups allow-popups-to-escape-sandbox";

export const ArchivedCopy = Schema.Struct({
  archiveUrl: Schema.optional(Schema.String),
  capturedAt: Schema.Number,
  cardId: Schema.String,
  host: Schema.String,
  url: Schema.String,
});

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

export const ArchiveFrame = Html.component({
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
const Message = UiSchema.TaggedEnum({
  Checked: { found: Schema.Boolean },
});

// A cross-origin frame can't say it failed, so ask first.
const CheckCopy = Command.make(
  "CheckArchivedCopy",
  { args: { url: Schema.String } },
  ({ url }) =>
    HttpClient.head(url).pipe(
      Effect.map(({ status }) => status >= 200 && status < 300),
      Effect.orElseSucceed(() => false),
      Effect.map((found) => Message.Checked({ found })),
      Effect.provide(FetchHttpClient.layer),
      // No `traceparent`: the files host answers a plain HEAD, and a custom
      // header would make it a CORS preflight it refuses.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false)
    )
);

/** The copy Teak kept of a page that is gone, under a bar that says so. */
export const ArchivedCopyView = Html.component({
  name: "ArchivedCopy",
  props: ArchivedCopy,
  model: Schema.Literals(["loading", "ready", "missing"]),
  message: Message,
  reads: { i18n: I18n },
}).make({
  init: ($) =>
    $.props.archiveUrl
      ? $.set("loading").run(CheckCopy.make({ url: $.props.archiveUrl }))
      : $.set("missing"),
  update: {
    Checked: ($, { found }) => $.set(found ? "ready" : "missing"),
  },
  view: (h, status) => {
    const { archiveUrl, capturedAt, cardId, host, url } = h.props;
    const { i18n } = h.reads;
    const t = i18n.t("screens.openLink");
    const date = new Intl.DateTimeFormat(i18n.intl, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(capturedAt);
    const body = () => {
      if (status === "missing") {
        return Missing(h, {
          key: "missing",
          props: { label: t("tryOriginal"), text: t("archiveMissing"), url },
        });
      }
      return status === "ready" && archiveUrl
        ? ArchiveFrame(h, {
            key: "frame",
            props: { src: archiveUrl, title: t("frameTitle", { host }) },
          })
        : h.div.class("min-h-0 flex-1 bg-white").children();
    };
    return h.div.class("bg-background flex h-dvh flex-col").children(
      Bar(h, {
        key: "bar",
        props: {
          card: t("openInTeak"),
          detail: t("noLongerAvailable", { date, host }),
          href: APP_BASE_PATH + cardHref(cardId),
          more: t("moreActions"),
          original: t("tryOriginal"),
          short: t("noLongerAvailableShort"),
          title: t("archivedCopy"),
          url,
        },
      }),
      body()
    );
  },
});

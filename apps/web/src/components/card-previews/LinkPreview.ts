import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { ArrowUpRight, ImagePlus } from "vadivam";
import { Favicon } from "@/components/media/Favicon";
import {
  Media,
  mediaOf,
  Refreshed,
  RefreshMedia,
  refreshable,
  refreshed,
} from "@/components/media/freshMedia";
import { badgeVariants } from "@/components/ui/badge";
import { Icon } from "@/components/ui/Icon";

const optional = Schema.NullOr(Schema.String);
const Images = Schema.Array(
  Schema.Struct({ alt: Schema.String, url: Schema.String })
);
/**
 * Beside its details a link shows everything. In one column its picture comes
 * first, the card's own title follows, and `about` is the rest.
 */
export const LinkPart = Schema.Literals(["about", "all", "picture"]);

const Props = Schema.Struct({
  cardId: Schema.String,
  part: LinkPart,
  title: Schema.String,
  description: optional,
  hostname: optional,
  icon: optional,
  byline: optional,
  note: optional,
  href: optional,
  archived: Schema.Boolean,
  archiveHint: optional,
  archiveLabel: Schema.String,
  addImage: optional,
  /** The picture being uploaded, shown over the card's own. */
  upload: Schema.NullOr(
    Schema.Struct({ alt: Schema.String, url: Schema.String })
  ),
  /** The card's pictures, best first: the next one shows when one fails. */
  images: Images,
  facts: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.String })
  ),
  media: Schema.Array(
    Schema.Struct({
      video: Schema.Boolean,
      url: Schema.String,
      label: Schema.String,
      poster: optional,
      mime: optional,
      width: optional,
      height: optional,
    })
  ),
});
const actions = {
  Open: {},
  File: { file: Schema.instanceOf(File) },
};
const Action = UiSchema.TaggedEnum(actions);
const Local = UiSchema.TaggedEnum({
  ...actions,
  Failed: { src: Schema.String },
  ImagesChanged: {},
  Drag: { active: Schema.Boolean },
});
const Message = Schema.Union([Local, Refreshed]);
const Model = Schema.Struct({
  dragging: Schema.Boolean,
  failedImages: Schema.Array(Schema.String),
  media: Media,
});
type H = Html.H<typeof Message.Type>;
type P = typeof Props.Type;
type State = typeof Model.Type;

const sameImages = Schema.toEquivalence(Images);
const nextImage = (images: P["images"], failed: readonly string[]) =>
  mediaOf(images.find(({ url }) => !failed.includes(url))?.url);
const shownImage = (p: P, { media }: State) => {
  if (p.upload) {
    return { src: p.upload.url, alt: p.upload.alt };
  }
  return media.src
    ? {
        src: media.src,
        alt: p.images.find(({ url }) => url === media.given)?.alt ?? "",
      }
    : null;
};
type Shown = ReturnType<typeof shownImage>;

function picture(h: H, p: P, shown: Shown) {
  if (!shown) {
    return h.div
      .class(
        "text-muted-foreground flex h-32 flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed text-sm"
      )
      .children(Icon(h, ImagePlus, { class: "size-5" }), p.addImage);
  }
  const img = h.img
    .key(shown.src)
    .attrs({ src: shown.src, alt: shown.alt })
    .class(
      "h-auto max-h-[30vh] w-auto max-w-full self-start rounded-2xl border bg-muted object-cover object-top md:max-h-[50vh]"
    );
  if (p.upload) {
    return h.span
      .attr("aria-busy", "true")
      .class("relative block self-start overflow-hidden rounded-2xl")
      .children(
        img,
        h.span
          .attr("aria-hidden", "true")
          .class("bg-background/50 absolute inset-0 animate-pulse")
      );
  }
  return img
    .attrs({ width: "1200", height: "630" })
    .on("error", Local.Failed({ src: shown.src }));
}
function thumbnail(h: H, p: P, shown: Shown, over: boolean) {
  if (!p.addImage) {
    return shown ? picture(h, p, shown) : null;
  }
  return h.div
    .attrs({
      "data-drop-target": over ? "active" : undefined,
      "data-no-drop": "",
    })
    .class(
      "relative rounded-2xl outline-2 outline-offset-4 transition-[outline-color]",
      over ? "outline-primary outline-dashed" : "outline-transparent",
      shown !== null && "self-start"
    )
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("dragenter", Local.Drag({ active: true }))
    .on("dragleave", Local.Drag({ active: false }))
    .on("drop", ({ files: [file] }) =>
      file ? Local.File({ file }) : Local.Drag({ active: false })
    )
    .children(picture(h, p, shown));
}
function metadata(h: H, p: P) {
  if (!(p.hostname || p.byline || p.archiveHint)) {
    return null;
  }
  // The chip sits inside the real link. Keep one interactive element and
  // show the same hint on keyboard focus as on pointer hover.
  const chip =
    p.archiveHint &&
    h.span.class("group/archive relative shrink-0").children(
      h.span
        .attr("data-slot", "badge")
        .class(badgeVariants({ variant: "outline" }))
        .children(p.archiveLabel),
      h.span
        .attr("role", "tooltip")
        .class(
          "bg-foreground text-background pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 hidden w-44 -translate-x-1/2 rounded-md px-3 py-1.5 text-xs text-balance group-focus-visible:block group-hover/archive:block"
        )
        .children(p.archiveHint)
    );
  return h.div
    .class("text-muted-foreground flex min-w-0 items-center gap-2 text-sm")
    .children(
      p.hostname &&
        Favicon(h, {
          key: "favicon",
          props: { class: "size-4", src: p.icon },
        }),
      p.hostname &&
        h.span.class("max-w-[60%] shrink-0 truncate").children(p.hostname),
      chip,
      p.hostname &&
        p.byline &&
        h.span.attr("aria-hidden", "true").class("shrink-0").children("·"),
      p.byline &&
        h.span
          .attr("title", p.byline)
          .class("min-w-0 truncate")
          .children(p.byline)
    );
}
const description = (h: H, p: P) =>
  p.description &&
  h.p
    .class("text-muted-foreground line-clamp-3 pt-1 text-sm leading-relaxed")
    .children(p.description);
function details(h: H, p: P) {
  const heading = h.div.class("flex items-start gap-2").children(
    h.h2
      .class(
        "min-w-0 flex-1 text-lg leading-snug font-semibold text-balance break-words underline-offset-4 group-hover:underline"
      )
      .children(p.title),
    Icon(h, ArrowUpRight, {
      class: "text-muted-foreground mt-1 size-4 shrink-0",
    })
  );
  return h.div
    .class("space-y-1.5 px-1")
    .children(heading, metadata(h, p), description(h, p));
}
const note = (h: H, p: P) =>
  p.note &&
  h.p
    .attr("dir", "auto")
    .class("modal:px-1 text-sm leading-relaxed break-words")
    .children(p.note);
function facts(h: H, p: P) {
  if (!p.facts.length) {
    return null;
  }
  return h.dl
    .class("modal:pt-4 grid grid-cols-2 gap-2 modal:grid-cols-4")
    .children(
      p.facts.map((fact) =>
        h.div
          .class("bg-card flex flex-col gap-0.5 rounded-xl border px-3 py-2")
          .children(
            h.dt
              .class(
                "text-muted-foreground truncate text-xs font-medium tracking-wide uppercase"
              )
              .children(fact.label),
            h.dd
              .class("text-foreground text-sm font-semibold break-words")
              .children(fact.value)
          )
      )
    );
}
function attachments(h: H, p: P) {
  if (!p.media.length) {
    return null;
  }
  return h.div.class("flex flex-col gap-4").children(
    p.media.map((item) =>
      item.video
        ? h.video
            .key(item.url)
            .attrs({
              "aria-label": item.label,
              controls: "",
              playsinline: "",
              poster: item.poster ?? undefined,
              preload: "metadata",
            })
            .class("w-full rounded-xl border bg-black")
            .children(
              h.source.attrs({ src: item.url, type: item.mime ?? undefined }),
              h.track.attr("kind", "captions")
            )
        : h.img
            .key(item.url)
            .attrs({
              alt: item.label,
              src: item.url,
              width: item.width ?? undefined,
              height: item.height ?? undefined,
            })
            .class("w-full rounded-xl border object-contain")
    )
  );
}

export const LinkPreview = Html.component({
  name: "LinkPreview",
  props: Props,
  model: Model,
  message: Message,
  events: Action,
}).make({
  init: ($) => ({
    dragging: false,
    failedImages: [],
    media: nextImage($.props.images, []),
  }),
  onPropsChange: (props, previous) =>
    sameImages(props.images, previous.images)
      ? undefined
      : Local.ImagesChanged(),
  update: ($, message) => {
    const { failedImages, media } = $.model;
    const { cardId, images } = $.props;
    const giveUp = () => {
      const failed = media.given
        ? [...failedImages, media.given]
        : failedImages;
      return $.evolve({
        failedImages: failed,
        media: nextImage(images, failed),
      });
    };
    switch (message._tag) {
      case "Drag":
        return $.evolve({ dragging: message.active });
      case "File":
        return $.evolve({ dragging: false }).emit(message);
      case "ImagesChanged": {
        const next = nextImage(images, failedImages);
        return next.given === media.given ? $.model : $.evolve({ media: next });
      }
      case "Failed":
        if (message.src !== media.src) {
          return $.model;
        }
        return refreshable(media, cardId)
          ? $.evolve({ media: { ...media, retried: true } }).run(
              RefreshMedia.make({ cardId, url: message.src })
            )
          : giveUp();
      case "Refreshed": {
        const next = refreshed(media, message);
        return next.failed ? giveUp() : $.evolve({ media: next });
      }
      default:
        return $.emit(message);
    }
  },
  view: (h, state) => {
    const p = h.props;
    const shown = shownImage(p, state);
    if (p.part === "about") {
      return h.div
        .class("flex flex-col gap-4 empty:hidden")
        .children(
          (p.byline || p.archiveHint || p.description) &&
            h.div
              .class("space-y-1.5")
              .children(
                metadata(h, { ...p, hostname: null }),
                description(h, p)
              ),
          facts(h, p),
          note(h, p),
          attachments(h, p)
        );
    }
    const image = thumbnail(h, p, shown, state.dragging);
    const link = p.href
      ? h.a
          .class("group block")
          .attrs({
            "aria-label": p.part === "picture" ? p.title : undefined,
            href: p.href,
            rel: "noopener noreferrer",
            target: "_blank",
          })
          .on(
            "click",
            ({ button, alt, shift }) =>
              p.archived && button === 0 && !alt && !shift
                ? Local.Open()
                : undefined,
            { preventDefault: true }
          )
      : h.div.class("block");
    if (p.part === "picture") {
      return h.div
        .class("flex w-full flex-col")
        .children(image && (shown ? link.children(image) : image));
    }
    const body = h.div
      .class("flex flex-col gap-4")
      .children(shown && image, details(h, p));
    return h.div
      .class(
        "mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-6"
      )
      .children(
        !shown && image,
        link.children(body, facts(h, p)),
        note(h, p),
        attachments(h, p)
      );
  },
});

import "./previews.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { ImagePlus } from "vadivam";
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
 * A link's picture comes first, the card's own title follows, and `about` is
 * the rest.
 */
export const LinkPart = Schema.Literals(["about", "picture"]);

const Props = Schema.Struct({
  cardId: Schema.String,
  part: LinkPart,
  title: Schema.String,
  description: optional,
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
      .class("link-preview-no-picture")
      .children(Icon(h, ImagePlus, { class: "icon-lg" }), p.addImage);
  }
  const img = h.img
    .key(shown.src)
    .attrs({ src: shown.src, alt: shown.alt })
    .class("link-preview-picture");
  if (p.upload) {
    return h.span
      .attr("aria-busy", "true")
      .class("link-preview-picture-frame")
      .children(
        img,
        h.span.attr("aria-hidden", "true").class("link-preview-picture-loading")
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
      "link-preview-thumbnail",
      over ? "link-preview-thumbnail-drop" : "link-preview-thumbnail-idle",
      shown !== null && "link-preview-thumbnail-fit"
    )
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("dragenter", Local.Drag({ active: true }))
    .on("dragleave", Local.Drag({ active: false }))
    .on("drop", ({ files: [file] }) =>
      file ? Local.File({ file }) : Local.Drag({ active: false })
    )
    .children(picture(h, p, shown));
}
function archivedCopy(h: H, p: P) {
  if (!p.archiveHint) {
    return null;
  }
  // The chip sits inside the real link. Keep one interactive element and
  // show the same hint on keyboard focus as on pointer hover.
  return h.div.class("link-preview-archive").children(
    h.span.class("link-preview-archive-badge").children(
      h.span
        .attr("data-slot", "badge")
        .class(badgeVariants({ variant: "outline" }))
        .children(p.archiveLabel),
      h.span
        .attr("role", "tooltip")
        .class("link-preview-archive-tip")
        .children(p.archiveHint)
    )
  );
}
const description = (h: H, p: P) =>
  p.description &&
  h.p.class("link-preview-description").children(p.description);
const note = (h: H, p: P) =>
  p.note && h.p.attr("dir", "auto").class("link-preview-note").children(p.note);
function facts(h: H, p: P) {
  if (!p.facts.length) {
    return null;
  }
  return h.dl
    .class("link-preview-facts")
    .children(
      p.facts.map((fact) =>
        h.div
          .class("link-preview-fact")
          .children(
            h.dt.class("link-preview-fact-name").children(fact.label),
            h.dd.class("link-preview-fact-value").children(fact.value)
          )
      )
    );
}
function attachments(h: H, p: P) {
  if (!p.media.length) {
    return null;
  }
  return h.div.class("link-preview-attachments").children(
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
            .class("link-preview-video")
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
            .class("link-preview-image")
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
    const failed = media.given ? [...failedImages, media.given] : failedImages;
    const next = nextImage(images, failed);
    const giveUp = () => $.evolve({ failedImages: failed, media: next });
    switch (message._tag) {
      case "Drag":
        return $.evolve({ dragging: message.active });
      case "File":
        return $.evolve({ dragging: false }).emit(message);
      case "ImagesChanged": {
        const current = nextImage(images, failedImages);
        return current.given === media.given
          ? $.model
          : $.evolve({ media: current });
      }
      case "Failed":
        if (message.src !== media.src) {
          return $.model;
        }
        return refreshable(media, cardId)
          ? $.evolve({ media: { ...media, retried: true } }).run(
              RefreshMedia.make({
                cardId,
                hasFallback: next.src !== null,
                url: message.src,
              })
            )
          : giveUp();
      case "Refreshed": {
        const fresh = refreshed(media, message);
        return fresh.failed ? giveUp() : $.evolve({ media: fresh });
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
        .class("link-preview")
        .children(
          (p.archiveHint || p.description) &&
            h.div
              .class("stack-sm")
              .children(archivedCopy(h, p), description(h, p)),
          facts(h, p),
          note(h, p),
          attachments(h, p)
        );
    }
    const image = thumbnail(h, p, shown, state.dragging);
    const link = p.href
      ? h.a
          .class("link-preview-link")
          .attrs({
            "aria-label": p.title,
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
      : h.div.class("link-preview-block");
    return h.div
      .class("link-preview-body")
      .children(image && (shown ? link.children(image) : image));
  },
});

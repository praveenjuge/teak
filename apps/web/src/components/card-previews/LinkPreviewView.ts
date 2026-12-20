import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { ArrowUpRight, Globe, ImagePlus } from "vadivam";
import { badgeVariants } from "@/components/ui/badge";
import { Icon } from "@/components/ui/Icon";

const optional = Schema.NullOr(Schema.String);
const Props = Schema.Struct({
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
  uploading: Schema.Boolean,
  src: optional,
  alt: Schema.String,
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
  Failed: { src: Schema.String },
};
const Action = UiSchema.TaggedEnum(actions);
const Message = UiSchema.TaggedEnum({
  ...actions,
  IconFailed: { src: Schema.String },
  Drag: { active: Schema.Boolean },
});
type H = Html.H<typeof Message.Type>;
type P = typeof Props.Type;
function picture(h: H, p: P) {
  if (!p.src) {
    return h.div
      .class(
        "text-muted-foreground flex h-32 flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed text-sm"
      )
      .children(Icon(h, ImagePlus, { class: "size-5" }), p.addImage);
  }
  const img = h.img
    .key(p.src)
    .attrs({ src: p.src, alt: p.alt })
    .class(
      "h-auto max-h-[30vh] w-auto max-w-full self-start rounded-2xl border bg-muted object-cover object-top md:max-h-[50vh]"
    );
  if (p.uploading) {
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
    .on("error", Message.Failed({ src: p.src }));
}
function thumbnail(h: H, p: P, over: boolean) {
  if (!p.addImage) {
    return p.src ? picture(h, p) : null;
  }
  return h.div
    .attrs({
      "data-drop-target": over ? "active" : undefined,
      "data-no-drop": "",
    })
    .class(
      "relative rounded-2xl outline-2 outline-offset-4 transition-[outline-color]",
      over ? "outline-primary outline-dashed" : "outline-transparent",
      Boolean(p.src) && "self-start"
    )
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("dragenter", Message.Drag({ active: true }))
    .on("dragleave", Message.Drag({ active: false }))
    .on("drop", ({ files: [file] }) =>
      file ? Message.File({ file }) : Message.Drag({ active: false })
    )
    .children(picture(h, p));
}
function metadata(h: H, p: P, failed: string | null) {
  if (!(p.hostname || p.byline)) {
    return null;
  }
  const favicon =
    p.icon && failed !== p.icon
      ? h.img
          .attrs({
            src: p.icon,
            alt: "",
            height: "14",
            width: "14",
            decoding: "async",
            loading: "lazy",
          })
          .class("size-4 shrink-0 rounded-[3px]")
          .on("error", Message.IconFailed({ src: p.icon }))
      : Icon(h, Globe, { class: "text-muted-foreground size-4 shrink-0" });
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
      p.hostname && favicon,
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
function details(h: H, p: P, failed: string | null) {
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
    .children(
      heading,
      metadata(h, p, failed),
      p.description &&
        h.p
          .class(
            "text-muted-foreground line-clamp-3 pt-1 text-sm leading-relaxed"
          )
          .children(p.description)
    );
}
function facts(h: H, p: P) {
  if (!p.facts.length) {
    return null;
  }
  return h.dl
    .class("grid grid-cols-2 gap-2 pt-4 sm:grid-cols-4")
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

export const LinkPreviewView = Html.component({
  name: "LinkPreview",
  props: Props,
  model: Schema.Struct({ dragging: Schema.Boolean, failedIcon: optional }),
  message: Message,
  events: Action,
}).make({
  init: () => ({ dragging: false, failedIcon: null }),
  update: ($, message) => {
    switch (message._tag) {
      case "Drag":
        return $.evolve({ dragging: message.active });
      case "File":
        return $.evolve({ dragging: false }).emit(message);
      case "IconFailed":
        return $.evolve({ failedIcon: message.src });
      default:
        return $.emit(message);
    }
  },
  view: (h, state) => {
    const p = h.props;
    const image = thumbnail(h, p, state.dragging);
    const link = p.href
      ? h.a
          .class("group block")
          .attrs({ href: p.href, target: "_blank", rel: "noopener noreferrer" })
          .on(
            "click",
            ({ button, alt, shift }) =>
              p.archived && button === 0 && !alt && !shift
                ? Message.Open()
                : undefined,
            { preventDefault: true }
          )
      : h.div.class("block");
    const body = h.div
      .class("flex flex-col gap-4")
      .children(p.src && image, details(h, p, state.failedIcon));
    return h.div
      .class(
        "mx-auto flex min-h-full w-full max-w-2xl flex-col justify-center gap-6"
      )
      .children(
        !p.src && image,
        link.children(body, facts(h, p)),
        p.note &&
          h.p
            .attr("dir", "auto")
            .class("px-1 text-sm leading-relaxed break-words")
            .children(p.note),
        attachments(h, p)
      );
  },
});

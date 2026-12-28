import type { TileRow, TileTask } from "@teak/shared/cards/cardTileText";
import { Schema } from "effect";
import type * as Html from "effect/ui/html/Html";
import {
  Check,
  CircleCheck,
  File,
  Globe,
  GlobeX,
  Heart,
  Highlighter,
  MessageSquareText,
  Play,
} from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { Refreshed } from "../media/freshMedia";
import { AUDIO_WAVE_BAR_WIDTH_PX } from "./audioWaveBars";
import {
  CARD_FRAME,
  CARD_MARK,
  CARD_PREVIEW,
  CARD_TILE,
  MEDIA_SURFACE,
  readableTextOn,
} from "./cardDisplay";
import { picture, type TilePicture } from "./tilePicture";
import { HoverVideoTile, playBadge, ScrubTile, type Strip } from "./tileVideo";

type Site = { readonly host: string; readonly icon: string | null } | null;

/** What a tile shows, by the card's type. */
export type TileBody =
  | {
      readonly _tag: "Note";
      readonly body: string | null;
      readonly empty: string;
      readonly heading: string | null;
      /** A note with tasks, line by line; null for any other. */
      readonly rows: readonly TileRow[] | null;
      readonly source: string | null;
    }
  | {
      readonly _tag: "Quote";
      readonly body: string | null;
      readonly source: string | null;
    }
  | { readonly _tag: "Plain"; readonly body: string | null }
  | { readonly _tag: "Palette"; readonly colors: readonly string[] }
  | {
      readonly _tag: "Audio";
      readonly duration: string | null;
      readonly heights: readonly string[];
    }
  | {
      readonly _tag: "Image";
      readonly color: string | null;
      readonly picture: TilePicture | null;
      readonly ratio: number;
      readonly under: string | null;
    }
  | {
      readonly _tag: "Video";
      readonly duration: string | null;
      /** A strip of frames to scrub through, or a video to play, on hover. */
      readonly hover: typeof Strip.Type | { readonly video: string } | null;
      readonly isGif: boolean;
      readonly picture: TilePicture | null;
      readonly ratio: number;
      readonly under: string | null;
    }
  | {
      readonly _tag: "Document";
      readonly format: string | null;
      readonly picture: TilePicture | null;
      readonly ratio: number;
      readonly title: string;
    }
  | {
      readonly _tag: "Link";
      readonly match: {
        readonly after: string;
        readonly before: string;
        readonly label: string;
        readonly marked: string;
        readonly note: boolean;
      } | null;
      readonly picture: TilePicture | null;
      readonly price: string | null;
      readonly ratio: number;
      readonly site: Site;
      readonly title: string;
      /** Wider than its tile: cropped around the center, not from the top. */
      readonly wide: boolean;
    };
type Body<Tag extends TileBody["_tag"]> = Extract<TileBody, { _tag: Tag }>;

export interface TileMarks {
  /** "Marked as read" and the like, or null while it isn't done. */
  readonly done: string | null;
  readonly favorited: boolean;
  /** "Gone from the web", or null while its page is there. */
  readonly gone: string | null;
}

const PictureFailed = Schema.TaggedStruct("PictureFailed", {
  url: Schema.String,
});
const IconFailed = Schema.TaggedStruct("IconFailed", {
  icon: Schema.String,
});
/** A task's box was pressed: `checked` is what it asks for. */
export const Ticked = Schema.TaggedStruct("Ticked", {
  checked: Schema.Boolean,
  line: Schema.Number,
  text: Schema.String,
});
export const TileMessage = Schema.Union([
  IconFailed,
  PictureFailed,
  Refreshed,
  Schema.TaggedStruct("SourceChanged", {}),
  Ticked,
]);
type H = Html.H<typeof TileMessage.Type>;

const pictureFailed = (url: string) => PictureFailed.make({ url });

const words = (h: H) => h.div.class(CARD_TILE, "tile-words");

const sourceLine = (h: H, source: string | null) =>
  source && h.p.attr("dir", "ltr").class("tile-source").children(source);

const MAX_TASK_KEY = 9;

const HEADING = "tile-heading";
const SHORT_NOTE = 80;
const NOTE_TEXT = "tile-note";

const noteHeading = (h: H, heading: string | null) =>
  heading &&
  h.p.attr("dir", "auto").class("clamp-2", HEADING).children(heading);

/**
 * A task with its box. The box takes no focus, like the tile's other
 * buttons: the card is one stop, and its number is the key that ticks it.
 */
const taskRow = (h: H, task: TileTask, tickable: boolean, number: number) => {
  const { checked, depth = 0, line, name, text } = task;
  const box = h.span
    .attrs({
      "aria-checked": `${checked}`,
      "aria-label": text,
      role: "checkbox",
    })
    .class("task-box", tickable && "task-box-tickable")
    .children(
      h.span
        .class("task-box-square", checked ? "is-checked" : "task-box-open")
        .children(
          checked
            ? Icon(h, Check, { class: "task-check", strokeWidth: 3.5 })
            : tickable &&
                number <= MAX_TASK_KEY &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("task-key")
                  .children(`${number}`)
        )
    );
  return h.div
    .class("task-row")
    .style({ paddingInlineStart: depth > 0 ? `${depth * 1.25}rem` : null })
    .children(
      tickable
        ? box.on(
            "click",
            Ticked.make({ checked: !checked, line, text: name ?? text })
          )
        : box,
      h.span
        .attr("dir", "auto")
        .class("task-text", checked && "task-text-done")
        .children(text)
    );
};

const note = (
  h: H,
  { body, empty, heading, rows, source }: Body<"Note">,
  tickable: boolean
) => {
  if (rows) {
    return words(h).children(
      h.div.class(NOTE_TEXT).children(
        noteHeading(h, heading),
        rows.map((row, index) =>
          "line" in row
            ? taskRow(
                h,
                row,
                tickable,
                rows.slice(0, index + 1).filter((other) => "line" in other)
                  .length
              )
            : h.p.attr("dir", "auto").class("tile-note-text").children(row.text)
        )
      ),
      sourceLine(h, source)
    );
  }
  if (!(heading || body)) {
    return words(h).children(h.p.class("tile-note-empty").children(empty));
  }
  if (!heading && (body?.length ?? 0) <= SHORT_NOTE) {
    return words(h).children(
      h.p.attr("dir", "auto").class("tile-note-short", HEADING).children(body),
      sourceLine(h, source)
    );
  }
  return words(h).children(
    h.div.class(NOTE_TEXT).children(
      noteHeading(h, heading),
      h.p
        .attr("dir", "auto")
        .class("tile-note-line", heading && "muted")
        .children(body)
    ),
    sourceLine(h, source)
  );
};

const quote = (h: H, { body, source }: Body<"Quote">) =>
  h.figure.class(CARD_TILE, "tile-quote").children(
    h.span.attr("aria-hidden", "true").class("tile-quote-mark").children("“"),
    h.blockquote
      .attr("dir", "auto")
      .class(
        // Four lines and a source don't fit a tile in the narrowest columns.
        source ? "tile-quote-3-lines" : "tile-quote-4-lines",
        "tile-quote-text"
      )
      .children(body),
    source && h.figcaption(sourceLine(h, source))
  );

const palette = (h: H, { colors }: Body<"Palette">) =>
  h.div.class(CARD_TILE, "tile-palette").children(
    colors.map((hex) =>
      h.div
        .attr("title", hex)
        .class("tile-swatch")
        .style({ backgroundColor: hex, color: readableTextOn(hex) })
        .children(h.span.class("tile-swatch-code").children(hex))
    )
  );

const audio = (h: H, { duration, heights }: Body<"Audio">) =>
  h.div.class(CARD_TILE, "tile-audio").children(
    h.span
      .class("tile-audio-play")
      .children(Icon(h, Play, { class: "tile-audio-play-icon" })),
    h.div
      .class("tile-audio-bars")
      .children(
        heights.map((height) =>
          h.div
            .class("tile-audio-bar")
            .style({ height, width: `${AUDIO_WAVE_BAR_WIDTH_PX}px` })
        )
      ),
    // Muted text on the muted tile falls short of WCAG AA contrast.
    duration && h.span.class("tile-audio-length").children(duration)
  );

/** Room for a picture, over the local copy it takes the place of. */
const surface = (
  h: H,
  ratio: number,
  under: string | null = null,
  color: string | null = null
) =>
  h.div.class(MEDIA_SURFACE, under && "tile-surface").style({
    aspectRatio: String(ratio),
    backgroundColor: color,
    backgroundImage: under && `url("${under}")`,
  });

const image = (h: H, body: Body<"Image">) =>
  surface(h, body.ratio, body.under, body.color).children(
    body.picture && picture(h, body.picture, pictureFailed)
  );

const video = (h: H, body: Body<"Video">) => {
  const { duration, hover, isGif, picture: still, ratio, under } = body;
  const onEmit = {
    Failed: ({ url }: { url: string }) => pictureFailed(url),
  };
  if (hover && "video" in hover) {
    return HoverVideoTile(h, {
      onEmit,
      props: { duration, ratio, still, url: hover.video },
    });
  }
  if (hover) {
    return ScrubTile(h, {
      onEmit,
      props: { duration, ratio, scrub: hover, still },
    });
  }
  if (still) {
    return surface(h, ratio, under).children(
      picture(h, still, pictureFailed),
      !isGif && playBadge(h, duration)
    );
  }
  return surface(h, ratio)
    .class("tile-video")
    .children(Icon(h, Play, { class: "tile-video-icon" }));
};

const marks = (h: H, { done, favorited, gone }: TileMarks) =>
  (done || favorited || gone) &&
  h.span
    .attr("data-card-marks", "")
    .class("tile-marks")
    .children(
      gone &&
        h.span
          .attrs({ "aria-label": gone, role: "img", title: gone })
          .class(CARD_MARK)
          .children(Icon(h, GlobeX)),
      done &&
        h.span
          .attrs({ "aria-label": done, role: "img" })
          .class(CARD_MARK)
          .children(Icon(h, CircleCheck)),
      favorited &&
        h.span
          .attr("aria-hidden", "true")
          .class(CARD_MARK)
          .children(Icon(h, Heart, { class: "danger-filled" }))
    );

const footer = (h: H) =>
  h.div.attr("data-card-footer", "").class("tile-footer");

const footerText = (h: H, title: string, detail: string | null) => [
  h.p.attr("dir", "auto").class("tile-footer-text").children(title),
  detail && h.span.class("fine-print tabular no-shrink").children(detail),
];

const FALLBACK_PREVIEW = "tile-fallback";

const documentPage = (h: H, body: Body<"Document">, tileMarks: TileMarks) =>
  h.div.class(CARD_FRAME).children(
    body.picture
      ? h.div.class(CARD_PREVIEW, "tile-document").children(
          h.div
            .class("tile-document-page")
            .style({ aspectRatio: String(body.ratio) })
            .children(
              picture(h, body.picture, pictureFailed, {
                fade: false,
                fit: "picture-top",
              })
            )
        )
      : h.div
          .class(CARD_PREVIEW, FALLBACK_PREVIEW, "tile-document-empty")
          .children(
            Icon(h, File, {
              class: "header-icon-button muted",
              strokeWidth: 1.5,
            }),
            body.format &&
              h.span.class("tile-document-type").children(body.format)
          ),
    footer(h).children(
      Icon(h, File, { class: "icon-md muted" }),
      footerText(h, body.title, body.format),
      marks(h, tileMarks)
    )
  );

const link = (
  h: H,
  body: Body<"Link">,
  tileMarks: TileMarks,
  failedIcon: string | null
) => {
  const { match, site } = body;
  const siteIcon = (size: string) =>
    site &&
    (site.icon && site.icon !== failedIcon
      ? h.img
          .attrs({
            alt: "",
            decoding: "async",
            height: "14",
            loading: "lazy",
            src: site.icon,
            width: "14",
          })
          .class("no-shrink", size)
          .on("error", IconFailed.make({ icon: site.icon }))
      : Icon(h, Globe, { class: `muted no-shrink ${size}` }));
  return h.div.class(CARD_FRAME).children(
    body.picture
      ? h.div
          .class(CARD_PREVIEW, "tile-link-picture")
          .style({ "--link-image-ratio": String(body.ratio) })
          .children(
            picture(h, body.picture, pictureFailed, {
              fit: body.wide ? "picture-center" : "picture-top",
            })
          )
      : h.div
          .class(CARD_PREVIEW, FALLBACK_PREVIEW, "tile-link-plain")
          .children(
            site && [
              siteIcon("tile-link-icon"),
              h.p
                .attr("dir", "ltr")
                .class("tile-link-host")
                .children(site.host),
            ]
          ),
    match &&
      h.div
        .attrs({
          "aria-label": match.label,
          "data-highlight-match": "",
          role: "note",
        })
        .class("tile-link-words")
        .children(
          Icon(h, match.note ? MessageSquareText : Highlighter, {
            class: "tile-link-words-icon",
          }),
          h.p
            .attr("dir", "auto")
            .class("tile-link-words-text")
            .children(
              match.before,
              h.mark.class("tile-match").children(match.marked),
              match.after
            )
        ),
    footer(h).children(
      siteIcon("tile-footer-icon"),
      footerText(h, body.title, body.price),
      marks(h, tileMarks)
    )
  );
};

const tile = (
  h: H,
  body: TileBody,
  tileMarks: TileMarks,
  failedIcon: string | null,
  tickable: boolean
) => {
  switch (body._tag) {
    case "Note":
      return note(h, body, tickable);
    case "Quote":
      return quote(h, body);
    case "Palette":
      return palette(h, body);
    case "Audio":
      return audio(h, body);
    case "Image":
      return image(h, body);
    case "Video":
      return video(h, body);
    case "Document":
      return documentPage(h, body, tileMarks);
    case "Link":
      return link(h, body, tileMarks, failedIcon);
    default:
      return words(h).children(
        h.p.attr("dir", "auto").class("tile-text").children(body.body)
      );
  }
};

/**
 * What a card shows in the grid. Links and documents name themselves in a
 * footer, which holds their marks; other cards wear them in the corner.
 */
export const drawTile = (
  h: H,
  body: TileBody,
  tileMarks: TileMarks,
  failedIcon: string | null,
  /** A press on a task's box ticks it, rather than opening the card. */
  tickable: boolean
) => {
  const hasFooter = body._tag === "Link" || body._tag === "Document";
  return h.div
    .class("no-box")
    .children(
      tile(h, body, tileMarks, failedIcon, tickable),
      !hasFooter &&
        (tileMarks.done || tileMarks.favorited || tileMarks.gone) &&
        h.div.class("tile-corner").children(marks(h, tileMarks))
    );
};

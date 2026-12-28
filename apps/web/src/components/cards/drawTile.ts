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

const words = (h: H) => h.div.class(CARD_TILE, "flex flex-col p-4");

const sourceLine = (h: H, source: string | null) =>
  source &&
  h.p
    .attr("dir", "ltr")
    .class("text-muted-foreground truncate pt-1.5 text-xs")
    .children(source);

const MAX_TASK_KEY = 9;

const HEADING =
  "text-[17px] leading-snug font-semibold tracking-[-0.01em] break-words";
const SHORT_NOTE = 80;
const NOTE_TEXT =
  "min-h-0 flex-1 space-y-1.5 overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent)]";

const noteHeading = (h: H, heading: string | null) =>
  heading &&
  h.p.attr("dir", "auto").class("line-clamp-2", HEADING).children(heading);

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
    .class(
      "-m-1.5 shrink-0 p-1.5",
      tickable &&
        "group/box cursor-pointer pointer-coarse:-m-2.5 pointer-coarse:p-2.5"
    )
    .children(
      h.span
        .class(
          "mt-[3px] flex size-[15px] items-center justify-center rounded-[4px] border-[1.5px] transition-colors duration-150 motion-reduce:transition-none",
          checked
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/65 group-hover/box:border-primary bg-background"
        )
        .children(
          checked
            ? Icon(h, Check, { class: "size-2.5", strokeWidth: 3.5 })
            : tickable &&
                number <= MAX_TASK_KEY &&
                h.span
                  .attr("aria-hidden", "true")
                  .class(
                    "text-muted-foreground hidden text-[10px] leading-none font-medium group-has-[[data-slot=card]:focus-visible]/card:block"
                  )
                  .children(`${number}`)
        )
    );
  return h.div
    .class("flex items-start gap-2 text-[13px] leading-relaxed")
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
        .class(
          "line-clamp-2 min-w-0 flex-1 break-words",
          checked && "text-muted-foreground line-through"
        )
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
            : h.p
                .attr("dir", "auto")
                .class(
                  "text-muted-foreground text-[13px] leading-relaxed break-words"
                )
                .children(row.text)
        )
      ),
      sourceLine(h, source)
    );
  }
  if (!(heading || body)) {
    return words(h).children(
      h.p
        .class(
          "text-muted-foreground flex flex-1 items-center justify-center text-[13px] italic"
        )
        .children(empty)
    );
  }
  if (!heading && (body?.length ?? 0) <= SHORT_NOTE) {
    return words(h).children(
      h.p
        .attr("dir", "auto")
        .class("flex flex-1 items-center text-balance", HEADING)
        .children(body),
      sourceLine(h, source)
    );
  }
  return words(h).children(
    h.div.class(NOTE_TEXT).children(
      noteHeading(h, heading),
      h.p
        .attr("dir", "auto")
        .class(
          "text-[13px] leading-relaxed break-words whitespace-pre-line",
          heading && "text-muted-foreground"
        )
        .children(body)
    ),
    sourceLine(h, source)
  );
};

const quote = (h: H, { body, source }: Body<"Quote">) =>
  h.figure.class(CARD_TILE, "m-0 flex flex-col justify-center p-4").children(
    h.span
      .attr("aria-hidden", "true")
      .class(
        "text-primary pointer-events-none h-4 text-[40px] leading-[0.75] font-bold select-none"
      )
      .children("“"),
    h.blockquote
      .attr("dir", "auto")
      .class(
        // Four lines and a source don't fit a tile in the narrowest columns.
        source ? "line-clamp-3" : "line-clamp-4",
        "m-0 shrink-0 text-[17px] leading-snug font-medium tracking-[-0.01em] text-pretty break-words"
      )
      .children(body),
    source && h.figcaption(sourceLine(h, source))
  );

const palette = (h: H, { colors }: Body<"Palette">) =>
  h.div
    .class(CARD_TILE, "flex border-black/5 bg-transparent dark:border-white/10")
    .children(
      colors.map((hex) =>
        h.div
          .attr("title", hex)
          .class(
            "group/swatch flex min-w-0 flex-1 items-end justify-center overflow-hidden pb-2 transition-[flex-grow] duration-300 ease-out hover:flex-[2.6] motion-reduce:transition-none"
          )
          .style({ backgroundColor: hex, color: readableTextOn(hex) })
          .children(
            h.span
              .class(
                "font-mono text-[10px] font-medium whitespace-nowrap uppercase opacity-0 transition-opacity duration-200 group-hover/swatch:opacity-80"
              )
              .children(hex)
          )
      )
    );

const audio = (h: H, { duration, heights }: Body<"Audio">) =>
  h.div.class(CARD_TILE, "bg-muted flex items-center gap-3 px-4").children(
    h.span
      .class(
        "bg-foreground text-background flex size-9 shrink-0 items-center justify-center rounded-full"
      )
      .children(
        Icon(h, Play, { class: "size-3.5 translate-x-px fill-current" })
      ),
    h.div
      .class(
        "flex h-12 min-w-0 flex-1 items-center justify-between gap-px overflow-hidden"
      )
      .children(
        heights.map((height) =>
          h.div
            .class("bg-foreground/40 shrink-0 rounded-full")
            .style({ height, width: `${AUDIO_WAVE_BAR_WIDTH_PX}px` })
        )
      ),
    // Muted text on the muted tile falls short of WCAG AA contrast.
    duration &&
      h.span
        .class("text-foreground/70 shrink-0 text-xs tabular-nums")
        .children(duration)
  );

/** Room for a picture, over the local copy it takes the place of. */
const surface = (
  h: H,
  ratio: number,
  under: string | null = null,
  color: string | null = null
) =>
  h.div.class(MEDIA_SURFACE, under && "bg-cover bg-center").style({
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
    .class("flex items-center justify-center bg-black text-white")
    .children(Icon(h, Play, { class: "size-6 text-white" }));
};

const marks = (h: H, { done, favorited, gone }: TileMarks) =>
  (done || favorited || gone) &&
  h.span
    .attr("data-card-marks", "")
    .class("flex shrink-0 items-center gap-1")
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
          .children(
            Icon(h, Heart, { class: "fill-destructive text-destructive" })
          )
    );

const footer = (h: H) =>
  h.div
    .attr("data-card-footer", "")
    .class(
      "border-border/80 flex h-10 min-w-0 items-center gap-2 border-t pr-2 pl-3"
    );

const footerText = (h: H, title: string, detail: string | null) => [
  h.p
    .attr("dir", "auto")
    .class("min-w-0 flex-1 truncate text-[13px] leading-snug font-medium")
    .children(title),
  detail &&
    h.span
      .class("text-muted-foreground shrink-0 text-xs tabular-nums")
      .children(detail),
];

const FALLBACK_PREVIEW = "bg-muted flex flex-col items-center justify-center";

const documentPage = (h: H, body: Body<"Document">, tileMarks: TileMarks) =>
  h.div.class(CARD_FRAME).children(
    body.picture
      ? h.div
          .class(CARD_PREVIEW, "bg-muted flex items-end justify-center pt-4")
          .children(
            h.div
              .class(
                "relative w-[50%] overflow-hidden rounded-t-[4px] bg-white shadow-[0_10px_30px_-10px_rgb(0_0_0/0.35),0_0_0_1px_rgb(0_0_0/0.06)]"
              )
              .style({ aspectRatio: String(body.ratio) })
              .children(
                picture(h, body.picture, pictureFailed, {
                  fade: false,
                  fit: "object-top",
                })
              )
          )
      : h.div.class(CARD_PREVIEW, FALLBACK_PREVIEW, "gap-2").children(
          Icon(h, File, {
            class: "text-muted-foreground size-9",
            strokeWidth: 1.5,
          }),
          body.format &&
            h.span
              .class("text-foreground/70 text-xs font-semibold tracking-wide")
              .children(body.format)
        ),
    footer(h).children(
      Icon(h, File, { class: "text-muted-foreground size-4" }),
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
          .class("shrink-0", size)
          .on("error", IconFailed.make({ icon: site.icon }))
      : Icon(h, Globe, { class: `text-muted-foreground shrink-0 ${size}` }));
  return h.div.class(CARD_FRAME).children(
    body.picture
      ? h.div
          .class(
            CARD_PREVIEW,
            "card-grid:aspect-(--link-image-ratio) bg-(--tile-color,transparent)"
          )
          .style({ "--link-image-ratio": String(body.ratio) })
          .children(
            picture(h, body.picture, pictureFailed, {
              fit: body.wide ? "object-center" : "object-top",
            })
          )
      : h.div
          .class(CARD_PREVIEW, FALLBACK_PREVIEW, "gap-2.5 p-4")
          .children(
            site && [
              siteIcon("size-10 rounded-[10px]"),
              h.p
                .attr("dir", "ltr")
                .class("text-muted-foreground max-w-full truncate text-[13px]")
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
        .class(
          "border-border/80 text-muted-foreground flex gap-1.5 border-t px-3 py-2 text-xs leading-snug"
        )
        .children(
          Icon(h, match.note ? MessageSquareText : Highlighter, {
            class: "mt-px size-3.5 shrink-0",
          }),
          h.p
            .attr("dir", "auto")
            .class("text-foreground/80 line-clamp-2 min-w-0")
            .children(
              match.before,
              h.mark
                .class("text-foreground rounded-[2px] bg-(--highlight) px-px")
                .children(match.marked),
              match.after
            )
        ),
    footer(h).children(
      siteIcon("size-4 rounded"),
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
        h.p
          .attr("dir", "auto")
          .class("line-clamp-5 text-[13px] font-medium break-words")
          .children(body.body)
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
    .class("contents")
    .children(
      tile(h, body, tileMarks, failedIcon, tickable),
      !hasFooter &&
        (tileMarks.done || tileMarks.favorited || tileMarks.gone) &&
        h.div
          .class("pointer-events-none absolute right-2 bottom-2 z-10")
          .children(marks(h, tileMarks))
    );
};

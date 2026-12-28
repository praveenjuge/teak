import { parseArticleImageToken } from "@teak/shared/text/article";
import {
  type PreparedMarkdown,
  withoutTitle,
} from "@teak/shared/text/preparedText";
import type * as Html from "effect/ui/html/Html";
import { Favicon } from "@/components/media/Favicon";
import { MediaImage } from "@/components/media/MediaImage";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { skeleton } from "@/components/ui/parts";
import { drawMarkdown, type MarkdownRenderOptions } from "./PreparedMarkdown";

/** The reader's parts. `ArticleReader.tsx` holds its state. */

export const READING_COLUMN = "mx-auto w-full max-w-[68ch]";
const lines = [
  "w-full",
  "w-11/12",
  "w-full",
  "w-10/12",
  "w-full",
  "w-9/12",
  "w-full",
  "w-2/3",
];

export const articleSkeleton = <M>(
  h: Html.H<M>,
  { label, note }: { label: string; note: string | null }
) => {
  const line = (size: string) => skeleton(h, size).attr("aria-hidden", "true");
  return h.div
    .attrs({ "aria-label": label, role: "status" })
    .class(READING_COLUMN, "flex flex-col gap-3")
    .children(
      line("h-4 w-48"),
      line("mt-3 h-8 w-11/12"),
      line("h-8 w-3/5"),
      h.div
        .class("mt-6 flex flex-col gap-3")
        .children(lines.map((width) => line(`h-4 ${width}`))),
      note && h.p.class("text-muted-foreground mt-4 text-sm").children(note)
    );
};

export const articleMessage = <M>(
  h: Html.H<M>,
  {
    message,
    retry,
  }: {
    message: string;
    retry: { click: M; disabled: boolean; label: string } | null;
  }
) =>
  h.div
    .attr("role", "status")
    .class(READING_COLUMN, "flex flex-col items-start gap-2 py-8")
    .children(
      h.p.class("text-muted-foreground text-sm").children(message),
      retry &&
        h.button
          .attrs({ type: "button", "data-slot": "button" })
          .disabled(retry.disabled)
          .class(buttonVariants({ size: "sm", variant: "link" }), "h-auto px-0")
          .on("click", retry.click)
          .children(retry.label)
    );

export const articleFacts = <M>(
  h: Html.H<M>,
  {
    facts,
    host,
    icon,
  }: { facts: string[]; host: string | null; icon: string | null }
) =>
  h.header
    .class(
      "text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm"
    )
    .children(
      facts.map((fact, index) =>
        h.span.class("inline-flex min-w-0 items-center gap-1.5").children(
          index > 0 && h.span.attr("aria-hidden", "true").children("·"),
          index === 0 &&
            host &&
            Favicon(h, {
              key: "favicon",
              props: { class: "size-3.5", src: icon },
            }),
          h.span.class("truncate").children(fact)
        )
      )
    );

export const articleTitle = <M>(h: Html.H<M>, title: string) =>
  h.h1
    .class(
      "mt-4 text-2xl leading-tight font-semibold tracking-tight text-balance md:text-3xl"
    )
    .attr("dir", "auto")
    .children(title);

/**
 * The article's Markdown, never the page's HTML: GFM, the article's own
 * images, and links only over http, https and mailto.
 */
export const articleBody = <M>(
  h: Html.H<M>,
  text: PreparedMarkdown,
  cardId: string,
  imageUrls: readonly string[],
  title: string | null
) => {
  const options: MarkdownRenderOptions<M> = {
    demoteH1: true,
    image: ({ alt, key, src, title: caption }) => {
      // Only the article's own images, not a reference to one it doesn't have.
      const index = parseArticleImageToken(src);
      const url = index === null ? undefined : imageUrls[index];
      return url
        ? h.span.class("reader-figure").children(
            MediaImage(h, {
              key,
              props: {
                alt,
                cardId,
                class: "h-auto w-full rounded-lg",
                height: 512,
                lazy: true,
                src: url,
                width: 512,
              },
            }),
            caption && h.span.class("reader-caption").children(caption)
          )
        : null;
    },
    newTab: true,
    tableClass: "reader-table",
  };
  return h.div
    .class("contents")
    .attr("data-article-blocks", "")
    .children(drawMarkdown(h, withoutTitle(text, title), options));
};

export const articleFooter = <M>(
  h: Html.H<M>,
  {
    href,
    open,
    savedFrom,
    shortened,
  }: {
    href: string | null;
    /** Sent instead of following the link, for one with an archived copy. */
    open: M | null;
    savedFrom: string;
    shortened: string | null;
  }
) => {
  const [before, link, after] = savedFrom.split("{link}");
  return h.footer
    .class(
      "border-border/70 text-muted-foreground mt-12 flex flex-col gap-1 border-t pt-4 text-sm"
    )
    .children(
      shortened && h.p.children(shortened),
      h.p.children(
        before,
        h.a
          .class(
            "text-foreground font-medium underline decoration-1 underline-offset-4"
          )
          .attrs({
            href: href ?? undefined,
            rel: "noopener noreferrer",
            target: "_blank",
          })
          .on(
            "click",
            ({ button, alt, shift }) =>
              open !== null && button === 0 && !alt && !shift
                ? open
                : undefined,
            { preventDefault: true }
          )
          .children(link),
        after
      )
    );
};

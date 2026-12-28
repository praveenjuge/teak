import "./previews.css";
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

export const READING_COLUMN = "reading-column";
const lines = [
  "full-width",
  "reader-line-xl",
  "full-width",
  "reader-line-lg",
  "full-width",
  "reader-line-md",
  "full-width",
  "reader-line-sm",
];

export const articleSkeleton = <M>(
  h: Html.H<M>,
  { label, note }: { label: string; note: string | null }
) => {
  const line = (size: string) => skeleton(h, size).attr("aria-hidden", "true");
  return h.div
    .attrs({ "aria-label": label, role: "status" })
    .class(READING_COLUMN, "color-form")
    .children(
      line("skeleton-text-lg"),
      line("reader-skeleton-title"),
      line("reader-skeleton-title-end"),
      h.div
        .class("reader-skeleton-lines")
        .children(lines.map((width) => line(`skeleton-text ${width}`))),
      note && h.p.class("reader-skeleton-label").children(note)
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
    .class(READING_COLUMN, "reader-message")
    .children(
      h.p.class("note").children(message),
      retry &&
        h.button
          .attrs({ type: "button", "data-slot": "button" })
          .disabled(retry.disabled)
          .class(
            buttonVariants({ size: "sm", variant: "link" }),
            "reader-message-action"
          )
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
  h.header.class("reader-facts").children(
    facts.map((fact, index) =>
      h.span.class("reader-source").children(
        index > 0 && h.span.attr("aria-hidden", "true").children("·"),
        index === 0 &&
          host &&
          Favicon(h, {
            key: "favicon",
            props: { class: "icon-sm", src: icon },
          }),
        h.span.class("one-line").children(fact)
      )
    )
  );

export const articleTitle = <M>(h: Html.H<M>, title: string) =>
  h.h1.class("reader-title").attr("dir", "auto").children(title);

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
                class: "reader-image",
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
    .class("no-box")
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
  return h.footer.class("reader-footer").children(
    shortened && h.p.children(shortened),
    h.p.children(
      before,
      h.a
        .class("reader-original")
        .attrs({
          href: href ?? undefined,
          rel: "noopener noreferrer",
          target: "_blank",
        })
        .on(
          "click",
          ({ button, alt, shift }) =>
            open !== null && button === 0 && !alt && !shift ? open : undefined,
          { preventDefault: true }
        )
        .children(link),
      after
    )
  );
};

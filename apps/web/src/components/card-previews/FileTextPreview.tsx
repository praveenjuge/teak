import "@/styles/typeset.css";
import type { FileFormat } from "@teak/shared/fileFormats";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import type { Token } from "marked";
import { EffectView } from "@/components/ui/EffectView";
import { skeleton } from "@/components/ui/parts";
import { I18n } from "@/lib/i18n";
import { textPreviewKey } from "./fileTextPreviewCache";
import {
  type MarkdownRenderOptions,
  renderMarkdownTokens,
} from "./MarkdownRenderer";
import {
  LoadedText,
  LoadPreviewText,
  PreviewText,
  previewTextNow,
} from "./previewText";
import { SourceCode } from "./SourceCode";

const FINAL_NEWLINE = /\n$/u;

const markdownBody = <M,>(h: Html.H<M>, tokens: Token[]) => {
  const options: MarkdownRenderOptions<M> = {
    codeBlock: ({ code, key, language }) =>
      language
        ? SourceCode(h, {
            key,
            props: { code: code.replace(FINAL_NEWLINE, ""), language },
          })
        : h.code.children(code),
  };
  return h.div
    .class("typeset typeset-docs max-w-[37em] pb-6")
    .children(renderMarkdownTokens(h, tokens, options));
};

const SKELETON_LINES = [
  "h-7 w-2/5",
  "h-4 w-full",
  "h-4 w-11/12",
  "h-6 w-1/3",
  "h-4 w-10/12",
  "h-4 w-3/4",
];

const FileText = Html.component({
  name: "FileText",
  props: Schema.Struct({
    cacheKey: Schema.String,
    fileUrl: Schema.String,
    language: Schema.NullOr(Schema.String),
    markdown: Schema.Boolean,
  }),
  model: PreviewText,
  message: Schema.Union([LoadedText, Schema.TaggedStruct("FileChanged", {})]),
  reads: { i18n: I18n },
}).make({
  init: ($) => {
    const { cacheKey, fileUrl, markdown } = $.props;
    const text = previewTextNow(cacheKey, markdown);
    return text._tag === "Loading"
      ? $.set(text).run(
          LoadPreviewText.make({
            cacheKey,
            fileUrl,
            markdown,
            maxBytes: undefined,
          })
        )
      : text;
  },
  onPropsChange: (props, previous) =>
    props.cacheKey === previous.cacheKey && props.markdown === previous.markdown
      ? undefined
      : { _tag: "FileChanged" },
  update: ($, message) => {
    const { cacheKey, fileUrl, markdown } = $.props;
    if (message._tag === "LoadedText") {
      return message.cacheKey === cacheKey ? message.text : $.model;
    }
    const text = previewTextNow(cacheKey, markdown);
    return text._tag === "Loading"
      ? $.set(text).run(
          LoadPreviewText.make({
            cacheKey,
            fileUrl,
            markdown,
            maxBytes: undefined,
          })
        )
      : text;
  },
  view: (h, text) => {
    switch (text._tag) {
      case "Loading":
        return h.div
          .attrs({
            "aria-label": h.reads.i18n.t("cardPreviews.fileText")("loading"),
            role: "status",
          })
          .class("flex max-w-[37em] flex-col gap-3 pb-6")
          .children(
            SKELETON_LINES.map((size) =>
              skeleton(h, `rounded-md ${size}`).attr("aria-hidden", "true")
            )
          );
      case "Markdown":
        return h.lazy(markdownBody, text.tokens);
      case "Source":
        return h.div.class("contents").children(
          SourceCode(h, {
            key: "source",
            props: { code: text.text, language: h.props.language },
          })
        );
      default:
        return h.div.class("contents");
    }
  },
});

/** A Markdown or source file's text, as a page or as code. */
export function FileTextPreview({
  cardId,
  fileUrl,
  format,
}: {
  cardId?: string;
  fileUrl: string;
  format: FileFormat;
}) {
  return (
    <EffectView
      component={FileText}
      props={{
        cacheKey: textPreviewKey({ cardId, fileUrl }),
        fileUrl,
        language: format.language ?? null,
        markdown: format.preview === "markdown",
      }}
    />
  );
}

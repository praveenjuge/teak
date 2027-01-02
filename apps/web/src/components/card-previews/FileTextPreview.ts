import "./previews.css";
import "@/styles/typeset.css";
import type { PreparedNode } from "@teak/shared/text/preparedText";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { skeleton } from "@/components/ui/parts";
import { I18n } from "@/lib/i18n";
import { drawMarkdown } from "./PreparedMarkdown";
import {
  LoadedText,
  LoadPreviewText,
  PreparedViewSchema,
  PreviewText,
  previewTextNow,
} from "./previewText";
import { sourceCode } from "./SourceCode";

const markdownBody = <M>(h: Html.H<M>, nodes: readonly PreparedNode[]) =>
  h.div.class("typeset typeset-docs file-text").children(
    drawMarkdown(h, nodes, {
      codeBlock: ({ code, colors, language }) =>
        language
          ? sourceCode(h, { code, colors })
          : h.pre.attr("tabindex", "0").children(h.code.children(code)),
    })
  );

const SKELETON_LINES = [
  "file-line-title",
  "file-line-full",
  "file-line-xl",
  "file-line-heading",
  "file-line-lg",
  "skeleton-text-most",
];

/** A Markdown or source file's text, as a page or as code. */
export const FileTextPreview = Html.component({
  name: "FileText",
  props: Schema.Struct({
    cacheKey: Schema.String,
    fileUrl: Schema.String,
    view: PreparedViewSchema,
  }),
  model: PreviewText,
  message: Schema.Union([LoadedText, Schema.TaggedStruct("FileChanged", {})]),
  reads: { i18n: I18n },
}).make({
  init: ($) => {
    const text = previewTextNow($.props.cacheKey);
    return text._tag === "Loading"
      ? $.set(text).run(LoadPreviewText.make($.props))
      : text;
  },
  onPropsChange: (props, previous) =>
    props.cacheKey === previous.cacheKey ? undefined : { _tag: "FileChanged" },
  update: ($, message) => {
    const { cacheKey } = $.props;
    if (message._tag === "LoadedText") {
      return message.cacheKey === cacheKey ? message.text : $.model;
    }
    const text = previewTextNow(cacheKey);
    return text._tag === "Loading"
      ? $.set(text).run(LoadPreviewText.make($.props))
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
          .class("file-text-skeleton")
          .children(
            SKELETON_LINES.map((size) =>
              skeleton(h, `file-line ${size}`).attr("aria-hidden", "true")
            )
          );
      case "Ready":
        return text.text.kind === "markdown"
          ? h.lazy(markdownBody, text.text.nodes)
          : h.lazy(sourceCode, text.text);
      default:
        return h.div.class("no-box");
    }
  },
});

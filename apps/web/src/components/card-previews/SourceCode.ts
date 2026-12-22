import "./sourceCodePreview.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { grammarFor } from "./codeGrammars";
import type { HighlightNode } from "./highlightCode";
import type { MarkdownNode } from "./MarkdownRenderer";
import {
  HighlightCode,
  Highlighted,
  HighlightNodes,
  highlightedNow,
} from "./previewText";

function renderHighlightNode<M>(
  h: Html.H<M>,
  node: HighlightNode
): MarkdownNode<M> {
  if (node.type === "text") {
    return node.value;
  }
  if (node.type !== "element") {
    return null;
  }
  const classes = node.properties.className;
  // Never turn the worker's tree into HTML or pass through arbitrary attributes.
  return h.span
    .class(Array.isArray(classes) ? classes.join(" ") : undefined)
    .children(node.children.map((child) => renderHighlightNode(h, child)));
}

const coloursOf = ({ code, language }: { code: string; language?: string }) => {
  const grammar = grammarFor(language);
  return grammar === undefined
    ? { command: null, nodes: null }
    : {
        command: HighlightCode.make({ code, grammar }),
        nodes: highlightedNow(grammar, code) ?? null,
      };
};

/** Code as inert text, plain until its colours arrive. */
export const SourceCode = Html.component({
  name: "SourceCode",
  props: Schema.Struct({
    code: Schema.String,
    language: Schema.NullOr(Schema.String),
  }),
  model: Schema.NullOr(HighlightNodes),
  message: Schema.Union([Highlighted, Schema.TaggedStruct("CodeChanged", {})]),
}).make({
  init: ($) => {
    const { code, language } = $.props;
    const { command, nodes } = coloursOf({
      code,
      language: language ?? undefined,
    });
    return command && !nodes ? $.set(nodes).run(command) : nodes;
  },
  onPropsChange: (props, previous) =>
    props.code === previous.code && props.language === previous.language
      ? undefined
      : { _tag: "CodeChanged" },
  update: ($, message) => {
    const { code, language } = $.props;
    if (message._tag === "Highlighted") {
      return message.code === code &&
        message.grammar === grammarFor(language ?? undefined)
        ? message.nodes
        : $.model;
    }
    const { command, nodes } = coloursOf({
      code,
      language: language ?? undefined,
    });
    return command && !nodes ? $.set(nodes).run(command) : nodes;
  },
  view: (h, nodes) =>
    h.pre
      .attr("data-not-typeset", "")
      .class(
        "source-code-preview max-h-[70vh] overflow-auto rounded-xl p-4 font-mono text-xs leading-5"
      )
      .children(
        h.code.children(
          nodes?.map((node) => renderHighlightNode(h, node)) ?? h.props.code
        )
      ),
});

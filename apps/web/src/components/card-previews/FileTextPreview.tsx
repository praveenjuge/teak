import "@/styles/typeset.css";
import { useTranslations } from "@teak/i18n/react";
import type { FileFormat } from "@teak/shared/fileFormats";
import { Effect, Schema } from "effect";
import { useMemo, useState } from "react";
import "./sourceCodePreview.css";
import * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import { EffectView } from "@/components/ui/EffectView";
import { useScoped } from "@/lib/scoped";
import { grammarFor } from "./codeGrammars";
import {
  cachedFileTextPreview,
  requestFileTextPreview,
  textPreviewKey,
} from "./fileTextPreviewCache";
import type { HighlightNode } from "./highlightCode";
import {
  type MarkdownRenderOptions,
  renderMarkdownTokens,
} from "./MarkdownRenderer";
import { useHighlightedCode, useMarkdownTokens } from "./offThread";

function renderHighlightNode(
  h: Html.H<never>,
  node: HighlightNode
): View.Children<never, Html.Host>[number] {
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

const Source = Html.component({
  name: "SourcePreview",
  props: Schema.Struct({
    code: Schema.String,
    nodes: Schema.NullOr(
      Schema.declare<readonly HighlightNode[]>(Array.isArray)
    ),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.pre
      .attr("data-not-typeset", "")
      .class(
        "source-code-preview max-h-[70vh] overflow-auto rounded-xl p-4 font-mono text-xs leading-5"
      )
      .children(
        h.code.children(
          h.props.nodes?.map((node) => renderHighlightNode(h, node)) ??
            h.props.code
        )
      ),
});

interface SourceCodePreviewProps {
  code: string;
  language?: string;
}

export function SourceCodePreview({ code, language }: SourceCodePreviewProps) {
  const highlighted = useHighlightedCode(code, grammarFor(language));
  return (
    <EffectView
      component={Source}
      props={{ code, nodes: highlighted ?? null }}
    />
  );
}

const PREVIEW_RENDER_OPTIONS: MarkdownRenderOptions = {
  codeBlock: ({ code, language }) =>
    language ? (
      <SourceCodePreview code={code.replace(/\n$/u, "")} language={language} />
    ) : (
      <code>{code}</code>
    ),
  link: ({ children, href }) => (
    <a href={href} rel="noopener noreferrer">
      {children}
    </a>
  ),
};

export function SafeMarkdownPreview({ source }: { source: string }) {
  const tokens = useMarkdownTokens(source);
  const body = useMemo(
    () =>
      tokens ? renderMarkdownTokens(tokens, PREVIEW_RENDER_OPTIONS) : null,
    [tokens]
  );
  return body ? (
    <div className="typeset typeset-docs max-w-[37em] pb-6">{body}</div>
  ) : (
    <MarkdownPreviewSkeleton />
  );
}

interface FileTextPreviewProps {
  cardId?: string;
  fileUrl: string;
  format: FileFormat;
}

const Loading = Html.component({
  name: "FileTextLoading",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .attrs({ "aria-label": h.props.label, role: "status" })
      .class("flex max-w-[37em] flex-col gap-3 pb-6")
      .children(
        [
          "h-7 w-2/5",
          "h-4 w-full",
          "h-4 w-11/12",
          "h-6 w-1/3",
          "h-4 w-10/12",
          "h-4 w-3/4",
        ].map((size) =>
          h.div
            .attrs({ "aria-hidden": "true", "data-slot": "skeleton" })
            .class("bg-accent rounded-md animate-pulse", size)
        )
      ),
});

function MarkdownPreviewSkeleton() {
  const t = useTranslations("cardPreviews.fileText");
  return <EffectView component={Loading} props={{ label: t("loading") }} />;
}

export function FileTextPreview({
  cardId,
  fileUrl,
  format,
}: FileTextPreviewProps) {
  const cacheKey = textPreviewKey({ cardId, fileUrl });
  const initialSource = cachedFileTextPreview(cacheKey);
  const [source, setSource] = useState<string | null>(initialSource ?? null);
  const [isLoading, setIsLoading] = useState(initialSource === undefined);

  useScoped(() => {
    const cached = cachedFileTextPreview(cacheKey);
    if (cached !== undefined) {
      return Effect.sync(() => {
        setSource(cached);
        setIsLoading(false);
      });
    }
    return Effect.sync(() => {
      setSource(null);
      setIsLoading(true);
    }).pipe(
      Effect.andThen(
        requestFileTextPreview({ cacheKey, fileUrl }).pipe(
          Effect.orElseSucceed(() => null)
        )
      ),
      Effect.flatMap((text) =>
        Effect.sync(() => {
          if (text !== null) {
            setSource(text);
          }
          setIsLoading(false);
        })
      ),
      Effect.forkScoped
    );
  }, [cacheKey, fileUrl]);

  if (source === null) {
    return isLoading ? <MarkdownPreviewSkeleton /> : null;
  }

  return format.preview === "markdown" ? (
    <SafeMarkdownPreview source={source} />
  ) : (
    <SourceCodePreview code={source} language={format.language} />
  );
}

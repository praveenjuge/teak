import "@/styles/typeset.css";
import { useTranslations } from "@teak/i18n/react";
import type { FileFormat } from "@teak/shared/fileFormats";
import { Effect } from "effect";
import { type ReactNode, useMemo, useState } from "react";
import "./sourceCodePreview.css";
import { Skeleton } from "@/components/ui/skeleton";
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

const renderHighlightNode = (node: HighlightNode, key: number): ReactNode => {
  if (node.type === "text") {
    return node.value;
  }
  if (node.type !== "element") {
    return null;
  }
  const className = node.properties.className;
  return (
    <span
      className={Array.isArray(className) ? className.join(" ") : undefined}
      key={key}
    >
      {node.children.map(renderHighlightNode)}
    </span>
  );
};

interface SourceCodePreviewProps {
  code: string;
  language?: string;
}

export function SourceCodePreview({ code, language }: SourceCodePreviewProps) {
  const highlighted = useHighlightedCode(code, grammarFor(language));
  const content = highlighted ? highlighted.map(renderHighlightNode) : code;

  return (
    <pre
      className="source-code-preview max-h-[70vh] overflow-auto rounded-xl p-4 font-mono text-xs leading-5"
      data-not-typeset
    >
      <code>{content}</code>
    </pre>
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

function MarkdownPreviewSkeleton() {
  const t = useTranslations("cardPreviews.fileText");
  return (
    <div
      aria-label={t("loading")}
      className="flex max-w-[37em] flex-col gap-3 pb-6"
      role="status"
    >
      <Skeleton aria-hidden="true" className="h-7 w-2/5" />
      <Skeleton aria-hidden="true" className="h-4 w-full" />
      <Skeleton aria-hidden="true" className="h-4 w-11/12" />
      <Skeleton aria-hidden="true" className="h-6 w-1/3" />
      <Skeleton aria-hidden="true" className="h-4 w-10/12" />
      <Skeleton aria-hidden="true" className="h-4 w-3/4" />
    </div>
  );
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

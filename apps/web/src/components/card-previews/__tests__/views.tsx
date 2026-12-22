import { Effect, Layer } from "effect";
import * as Component from "effect/ui/Component";
import { EffectView } from "@/__tests__/helpers/EffectView";
import { HighlightWriter } from "@/lib/highlightWriter";
import { ArticleReader } from "../ArticleReader";
import { CardPreview } from "../CardPreview";
import { highlightCommands } from "../highlightCommands";

type PreviewProps = typeof CardPreview.Props.Type;
type ReaderProps = typeof ArticleReader.Props.Type;

/** An open card's preview, as the dialog shows it. */
export function Preview({
  card,
  onEmit,
}: {
  card: PreviewProps["card"];
  onEmit?: (event: typeof CardPreview.Events.Type) => void;
}) {
  return (
    <EffectView
      component={CardPreview}
      onEmit={onEmit}
      props={{
        canReplaceImage: true,
        card,
        content: card.content,
        uploadingPreviewUrl: null,
      }}
    />
  );
}

type Writer = typeof HighlightWriter.Service;

/** Highlights written with `writer` alone. */
export const highlightsWith = (writer: Partial<Writer>) =>
  highlightCommands.pipe(
    Layer.provideMerge(
      Layer.succeed(HighlightWriter, {
        create: () => Effect.void,
        remove: () => Effect.void,
        updateNote: () => Effect.void,
        ...writer,
      })
    )
  );

/** The reader, writing its highlights with `writer`. */
export const makeReader = (writer: Partial<Writer> = {}) => {
  const component = ArticleReader.pipe(
    Component.provide(highlightsWith(writer))
  );
  return function Reader({
    onEmit,
    ...props
  }: Partial<ReaderProps> &
    Pick<ReaderProps, "card"> & {
      onEmit?: (event: typeof ArticleReader.Events.Type) => void;
    }) {
    return (
      <EffectView
        component={component}
        onEmit={onEmit}
        props={{
          canRetry: false,
          full: false,
          highlights: null,
          jump: null,
          request: null,
          retrying: false,
          title: null,
          ...props,
        }}
      />
    );
  };
};

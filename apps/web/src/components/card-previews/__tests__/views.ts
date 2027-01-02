import { Effect, Layer } from "effect";
import * as Component from "effect/ui/Component";
import { draw } from "@/__tests__/helpers/page";
import { HighlightWriter } from "@/lib/highlightWriter";
import { ArticleReader } from "../ArticleReader";
import { CardPreview } from "../CardPreview";
import { highlightCommands } from "../highlightCommands";

type PreviewProps = Component.Props<typeof CardPreview>;
type ReaderProps = Component.Props<typeof ArticleReader>;

/** An open card's preview, as the dialog shows it. */
export function Preview({
  card,
  onEmit,
}: {
  card: PreviewProps["card"];
  onEmit?: (event: Component.Events<typeof CardPreview>) => void;
}) {
  return draw(
    CardPreview,
    {
      canReplaceImage: true,
      card,
      content: card.content ?? "",
      layout: "panel",
      linkPart: "picture",
      uploadingPreviewUrl: null,
    },
    onEmit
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
      onEmit?: (event: Component.Events<typeof ArticleReader>) => void;
    }) {
    return draw(
      component,
      {
        canRetry: false,
        full: false,
        highlights: null,
        jump: null,
        request: null,
        retrying: false,
        title: null,
        ...props,
      },
      onEmit
    );
  };
};

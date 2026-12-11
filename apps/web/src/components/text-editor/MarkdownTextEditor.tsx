import { Suspense, useDeferredValue, useRef, useState } from "react";
import { lazyWithPreload } from "../../lib/lazyWithPreload";
import {
  EditorFieldset,
  MarkdownStandIn,
  type StandInFocus,
} from "./MarkdownStandIn";
import type { MarkdownTextEditorProps } from "./types";

const LoadedMarkdownTextEditor = lazyWithPreload(() =>
  import("./LoadedMarkdownTextEditor").then((module) => module.default)
);

export const preloadMarkdownTextEditor = LoadedMarkdownTextEditor.preload;

export function MarkdownTextEditor(props: MarkdownTextEditorProps) {
  const standInFocus = useRef(false);
  const [Editor] = useState(
    () => LoadedMarkdownTextEditor.loaded() ?? LoadedMarkdownTextEditor
  );
  // An empty editor, such as the composer on every library page, starts as
  // the stand-in and becomes the editor in a render after the page shows:
  // making the editor took a good part of each click that opened the page.
  // The stand-in looks the same while empty and hands over what was typed
  // and the focus. One with a note in it opens as the editor at once.
  const [startsEmpty] = useState(() => props.value === "");
  const showEditor = useDeferredValue<boolean>(true, !startsEmpty);
  return (
    <Suspense fallback={<StandIn {...props} focus={standInFocus} />}>
      {showEditor ? (
        <Editor {...props} standInFocus={standInFocus} />
      ) : (
        <StandIn {...props} focus={standInFocus} />
      )}
    </Suspense>
  );
}

function StandIn(props: MarkdownTextEditorProps & { focus: StandInFocus }) {
  return (
    <EditorFieldset {...props}>
      <MarkdownStandIn {...props} />
    </EditorFieldset>
  );
}

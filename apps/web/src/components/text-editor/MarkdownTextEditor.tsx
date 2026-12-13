import { Effect } from "effect";
import { Suspense, useDeferredValue, useRef, useState } from "react";
import { lazyWithPreload } from "../../lib/lazyWithPreload";
import {
  EditorFieldset,
  MarkdownStandIn,
  type StandInFocus,
} from "./MarkdownStandIn";
import type { MarkdownTextEditorProps } from "./types";

const LoadedMarkdownTextEditor = lazyWithPreload(
  Effect.map(
    Effect.tryPromise(() => import("./LoadedMarkdownTextEditor")),
    (module) => module.default
  )
);

export const preloadMarkdownTextEditor = LoadedMarkdownTextEditor.preload;

export function MarkdownTextEditor(props: MarkdownTextEditorProps) {
  const standInFocus = useRef(false);
  const [Editor] = useState(
    () => LoadedMarkdownTextEditor.loaded() ?? LoadedMarkdownTextEditor
  );
  const [startsEmpty] = useState(() => props.value === "");
  const [activated, setActivated] = useState(false);
  const wantsEditor =
    props.variant !== "compact" ||
    !startsEmpty ||
    activated ||
    props.autoFocus === true ||
    props.value !== "";
  const showEditor = useDeferredValue(wantsEditor, !startsEmpty);
  const standIn = (
    <StandIn
      {...props}
      focus={standInFocus}
      onFocus={() => setActivated(true)}
    />
  );
  const content = showEditor ? (
    <Editor {...props} standInFocus={standInFocus} />
  ) : (
    standIn
  );
  return <Suspense fallback={standIn}>{content}</Suspense>;
}

function StandIn(
  props: MarkdownTextEditorProps & { focus: StandInFocus; onFocus: () => void }
) {
  return (
    <EditorFieldset {...props}>
      <MarkdownStandIn {...props} />
    </EditorFieldset>
  );
}

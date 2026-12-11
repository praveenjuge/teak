import { Effect } from "effect";
import "@editorcn/block-editor/style.css";
import "./editor.css";

import type { Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { useRef, useState } from "react";
import { useScopedLayout } from "@/lib/scoped";
import {
  EditorFieldset,
  MarkdownStandIn,
  type StandInFocus,
} from "./MarkdownStandIn";
import { RichMarkdownEditor } from "./RichMarkdownEditor";
import type { MarkdownTextEditorProps } from "./types";

export default function LoadedMarkdownTextEditor({
  standInFocus,
  ...props
}: MarkdownTextEditorProps & {
  standInFocus?: StandInFocus;
}) {
  const [handOver] = useState(() => Boolean(standInFocus?.current));
  // An empty editor looks the same as its stand-in, which covers the frames
  // before Tiptap has made the editor, so the composer never blinks out.
  const [startsEmpty] = useState(() => props.value === "");
  const [editor, setEditor] = useState<Editor | null>(null);
  const standIn = useRef<HTMLTextAreaElement>(null);
  const handedOver = useRef(false);
  const showStandIn = (handOver || startsEmpty) && !editor;

  useScopedLayout(
    () =>
      Effect.sync(() => {
        const textarea = standIn.current;
        if (handOver && textarea) {
          textarea.focus();
          textarea.setSelectionRange(
            textarea.value.length,
            textarea.value.length
          );
        }
      }),
    [handOver]
  );

  useScopedLayout(
    () =>
      Effect.sync(() => {
        // Once only, and never to a destroyed editor: a hidden <Activity> page
        // reruns this when it comes back, after useEditor destroyed the old one.
        const focused = handOver || Boolean(standInFocus?.current);
        if (focused && editor && !editor.isDestroyed && !handedOver.current) {
          handedOver.current = true;
          // Focus now: Tiptap's focus command waits a frame, and a keystroke in
          // that frame would land on the page.
          const { state, view } = editor;
          view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)));
          view.focus();
        }
      }),
    [editor, handOver, standInFocus]
  );

  return (
    <EditorFieldset {...props}>
      {showStandIn && standInFocus ? (
        <MarkdownStandIn
          {...props}
          autoFocus={false}
          focus={standInFocus}
          ref={standIn}
        />
      ) : null}
      <div className={showStandIn ? "hidden" : "contents"}>
        <RichMarkdownEditor
          {...props}
          autoFocus={props.autoFocus && !handOver}
          onEditorReady={setEditor}
        />
      </div>
    </EditorFieldset>
  );
}

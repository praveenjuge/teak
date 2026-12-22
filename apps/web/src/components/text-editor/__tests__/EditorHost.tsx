import { flushSync } from "react-dom";
import { EffectView } from "@/__tests__/helpers/EffectView";
import { MarkdownEditor } from "../MarkdownEditor";
import type { MarkdownTextEditorProps } from "../types";

export function MarkdownTextEditor(props: MarkdownTextEditorProps) {
  return (
    <EffectView
      component={MarkdownEditor}
      onEmit={(event) => {
        switch (event._tag) {
          case "Changed":
            // React would leave the render for later, since the editor's own
            // event isn't a keystroke to it. A key that closes the card in
            // between would then close it without this edit.
            flushSync(() => props.onChange(event.markdown));
            break;
          case "FullScreen":
            props.onOpenFullScreen?.();
            break;
          case "LimitExceeded":
            props.onLimitExceeded?.();
            break;
          case "OpenCard":
            props.cardLinks?.onOpenCard?.(event.cardId);
            break;
          case "PasteFiles":
            props.onPasteFiles?.(event.files);
            break;
          case "Save":
            props.onSaveShortcut?.();
            break;
          default:
            break;
        }
      }}
      props={{
        ariaLabel: props.ariaLabel,
        autoFocus: props.autoFocus ?? false,
        blurOnEscape: props.blurOnEscape ?? false,
        cardLinks: props.cardLinks,
        className: props.className,
        disabled: props.disabled ?? false,
        minHeight: props.minHeight,
        placeholder: props.placeholder,
        takesFiles: Boolean(props.onPasteFiles),
        takesFullScreen: Boolean(props.onOpenFullScreen),
        takesSave: Boolean(props.onSaveShortcut),
        value: props.value,
        variant: props.variant ?? "document",
      }}
    />
  );
}

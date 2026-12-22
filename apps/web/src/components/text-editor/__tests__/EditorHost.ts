import { draw } from "@/__tests__/helpers/page";
import { MarkdownEditor } from "../MarkdownEditor";
import type { MarkdownTextEditorProps } from "../types";

export function MarkdownTextEditor(props: MarkdownTextEditorProps) {
  return draw(
    MarkdownEditor,
    {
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
    },
    (event) => {
      switch (event._tag) {
        case "Changed":
          props.onChange(event.markdown);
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
    }
  );
}

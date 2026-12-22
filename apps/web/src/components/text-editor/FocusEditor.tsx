import { useTranslations } from "@teak/i18n/react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";
import { toast } from "@/components/ui/toast";
import { useDialogReturnFocus } from "../../hooks/useReturnFocus";
import { FocusEditorView } from "./FocusEditorView";
import type { CardLinkOptions } from "./types";

export interface FocusEditorProps {
  canSave: boolean;
  cardLinks?: CardLinkOptions;
  disabled?: boolean;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  onChange: (value: string) => void;
  onRequestClose: () => void;
  onSave: () => void | Promise<void>;
  open: boolean;
  placeholder: string;
  saveLabel?: string;
  title: string;
  value: string;
}

export function FocusEditor(props: FocusEditorProps) {
  const t = useTranslations("textEditor.note");
  const restore = useDialogReturnFocus(props.open);
  return (
    <EffectView
      component={FocusEditorView}
      onEmit={(event) => {
        switch (event._tag) {
          case "Changed":
            // Rendered before the next key, as in `MarkdownTextEditor`.
            flushSync(() => props.onChange(event.markdown));
            break;
          case "Closed":
            restore(props.fallbackFocusRef?.current);
            break;
          case "LimitExceeded":
            toast.error(t("tooLarge"));
            break;
          case "OpenCard":
            props.cardLinks?.onOpenCard?.(event.cardId);
            break;
          case "RequestedClose":
            props.onRequestClose();
            break;
          case "Save":
            void props.onSave();
            break;
          default:
            break;
        }
      }}
      props={{
        canSave: props.canSave,
        cardLinks: props.cardLinks,
        disabled: props.disabled ?? false,
        open: props.open,
        placeholder: props.placeholder,
        saveLabel: props.saveLabel,
        title: props.title,
        value: props.value,
      }}
    />
  );
}

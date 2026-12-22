import { useGlobalFileDrop } from "@/components/providers/GlobalFileDropProvider";
import { EffectView } from "@/components/ui/EffectView";
import { Composer, FirstNote } from "./Composer";

export interface AddCardFormProps {
  autoFocus?: boolean;
  onOpenCard?: (cardId: string) => void;
}

export function AddCardForm({
  autoFocus = false,
  onOpenCard,
}: AddCardFormProps) {
  const files = useGlobalFileDrop();
  return (
    <EffectView
      component={Composer}
      onEmit={(event) => files?.enqueueFiles(event.files)}
      props={{ autoFocus, onOpenCard }}
    />
  );
}

export function AddCardEmptyState({
  autoFocus = true,
  onOpenCard,
}: AddCardFormProps) {
  const files = useGlobalFileDrop();
  return (
    <EffectView
      component={FirstNote}
      onEmit={(event) => files?.enqueueFiles(event.files)}
      props={{ autoFocus, onOpenCard }}
    />
  );
}

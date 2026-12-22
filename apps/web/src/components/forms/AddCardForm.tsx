import { EffectView } from "@/components/ui/EffectView";
import { Composer, FirstNote } from "./Composer";

export interface AddCardFormProps {
  autoFocus?: boolean;
  onOpenCard?: (cardId: string) => void;
}

export const AddCardForm = ({
  autoFocus = false,
  onOpenCard,
}: AddCardFormProps) => (
  <EffectView component={Composer} props={{ autoFocus, onOpenCard }} />
);

export const AddCardEmptyState = ({
  autoFocus = true,
  onOpenCard,
}: AddCardFormProps) => (
  <EffectView component={FirstNote} props={{ autoFocus, onOpenCard }} />
);

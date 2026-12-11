import { useTranslations } from "@teak/i18n/react";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect } from "effect";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { useUpdateCardField } from "@/hooks/useCardMutations";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "../../hooks/useSingleFlight";

export interface EditLinkTarget {
  id: string;
  url: string;
}

/**
 * The address to save, or null when it isn't an http or https link: the
 * server refuses those too.
 */
export const editedLinkUrl = (value: string): string | null => {
  const trimmed = value.trim();
  return isSafeExternalUrl(trimmed) ? trimmed : null;
};

interface EditLinkDialogProps {
  card: EditLinkTarget | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

export function EditLinkDialog({
  card,
  onOpenChange,
  open,
}: EditLinkDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        {card ? (
          <EditLinkForm
            card={card}
            key={card.id}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function EditLinkForm({
  card,
  onDone,
}: {
  card: EditLinkTarget;
  onDone: () => void;
}) {
  const t = useTranslations("cards.editLink");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const inputId = useId();
  const updateCardField = useUpdateCardField();
  const [value, setValue] = useState(card.url);
  const [error, setError] = useState<string | null>(null);

  const [save, isSaving] = useSingleFlight(() => {
    const url = editedLinkUrl(value);
    if (!url) {
      setError(t("invalid"));
      return Effect.void;
    }
    if (url === card.url) {
      onDone();
      return Effect.void;
    }
    return updateCardField({
      cardId: card.id as string,
      field: "url",
      value: url,
    }).pipe(
      Effect.match({
        onFailure: (saveError) =>
          setError(errors.message(saveError, t("failed"))),
        onSuccess: () => {
          toast.success(t("saved"));
          onDone();
        },
      })
    );
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <form
        className="space-y-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={inputId}>{t("label")}</Label>
          <Input
            aria-describedby={error ? `${inputId}-error` : undefined}
            aria-invalid={error ? true : undefined}
            autoCapitalize="off"
            autoComplete="url"
            autoCorrect="off"
            autoFocus
            dir="ltr"
            id={inputId}
            inputMode="url"
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
            spellCheck={false}
            type="url"
            value={value}
          />
          {error ? (
            <p
              className="text-destructive text-sm"
              id={`${inputId}-error`}
              role="alert"
            >
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button onClick={onDone} type="button" variant="outline">
            {tc("cancel")}
          </Button>
          <Button disabled={isSaving || !value.trim()} type="submit">
            {isSaving ? tc("saving") : tc("save")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

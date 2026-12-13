import { useTranslations } from "@teak/i18n/react";
import { MAX_BULK_TAGS, MAX_TAG_NAME_LENGTH } from "@teak/shared/tags";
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
import { explainInvalidTagEdit, parseTagList } from "@/lib/cardTags";
import { useScoped } from "@/lib/scoped";

interface BulkTagsDialogProps {
  mode: "add" | "remove";
  onOpenChange: (open: boolean) => void;
  onSubmit: (tags: string[]) => void;
  open: boolean;
  selectedCount: number;
  suggestions?: string[];
}

export function BulkTagsDialog({
  mode,
  open,
  onOpenChange,
  onSubmit,
  selectedCount,
  suggestions = [],
}: BulkTagsDialogProps) {
  const t = useTranslations("selection.tagsDialog");
  const tc = useTranslations("common");
  const inputId = useId();
  const [input, setInput] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  useScoped(
    () =>
      Effect.sync(() => {
        if (open) {
          setInput("");
          setPicked([]);
        }
      }),
    [open]
  );

  // Removing names tags as cards have them, so a typed `#old` stays `#old`.
  const typed = input
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const tags = parseTagList(
    [...picked, input].join(","),
    mode === "remove" ? [...picked, ...typed] : picked
  );
  const invalid = explainInvalidTagEdit(tags, mode);
  let problem: string | null = null;
  if (invalid?.kind === "tooLong") {
    problem = t("tagTooLong", { max: MAX_TAG_NAME_LENGTH });
  } else if (invalid?.kind === "tooMany") {
    problem = t("tooManyTags", { max: MAX_BULK_TAGS });
  }
  const canSubmit = tags.length > 0 && !problem;

  const submit = () => {
    if (!canSubmit) {
      return;
    }
    onOpenChange(false);
    onSubmit(tags);
  };

  const togglePicked = (tag: string) =>
    setPicked((previous) =>
      previous.includes(tag)
        ? previous.filter((item) => item !== tag)
        : [...previous, tag]
    );

  const isAdd = mode === "add";

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isAdd
              ? t("addTitle", { count: selectedCount })
              : t("removeTitle", { count: selectedCount })}
          </DialogTitle>
          <DialogDescription>
            {isAdd ? t("addDescription") : t("removeDescription")}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {!isAdd && suggestions.length > 0 && (
            <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto">
              {suggestions.map((tag) => (
                <Button
                  aria-pressed={picked.includes(tag)}
                  className="max-w-full justify-start"
                  key={tag}
                  onClick={() => togglePicked(tag)}
                  size="sm"
                  title={tag}
                  type="button"
                  variant={picked.includes(tag) ? "default" : "outline"}
                >
                  <span className="truncate">{tag}</span>
                </Button>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <label className="sr-only" htmlFor={inputId}>
              {t("label")}
            </label>
            <Input
              autoFocus
              id={inputId}
              onChange={(event) => setInput(event.target.value)}
              placeholder={isAdd ? t("addPlaceholder") : t("removePlaceholder")}
              value={input}
            />
            {problem ? (
              <p className="text-destructive text-sm" role="alert">
                {problem}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {tc("cancel")}
            </Button>
            <Button disabled={!canSubmit} type="submit">
              {isAdd ? t("addSubmit") : t("removeSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

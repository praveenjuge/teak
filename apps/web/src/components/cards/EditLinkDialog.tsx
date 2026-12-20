import { useTranslations } from "@teak/i18n/react";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog } from "effect/ui/kit/Dialog";
import * as UiSchema from "effect/ui/UiSchema";
import { useId, useState } from "react";
import { X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import {
  dialogBackdrop,
  dialogPopup,
  dialogViewport,
} from "@/components/ui/dialogStyles";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { toast } from "@/components/ui/toast";
import { useUpdateCardField } from "@/hooks/useCardMutations";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { useServerErrors } from "@/hooks/useServerErrors";
import { useSingleFlight } from "../../hooks/useSingleFlight";

export interface EditLinkTarget {
  id: string;
  url: string;
}

export const editedLinkUrl = (value: string): string | null => {
  const trimmed = value.trim();
  return isSafeExternalUrl(trimmed) ? trimmed : null;
};

interface EditLinkDialogProps {
  card: EditLinkTarget | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

const Message = UiSchema.TaggedEnum({
  Input: { value: Schema.String },
  Submit: {},
  Close: {},
  Closed: {},
});
const Action = UiSchema.TaggedEnum({
  Save: { value: Schema.String },
  ClearError: {},
  Close: {},
  Closed: {},
});
const Props = Schema.Struct({
  open: Schema.Boolean,
  url: Schema.String,
  inputId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  label: Schema.String,
  cancel: Schema.String,
  save: Schema.String,
  close: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

function address(
  h: Html.H<typeof Message.Type>,
  p: typeof Props.Type,
  value: string
) {
  const input = h.input
    .attrs({
      id: p.inputId,
      type: "url",
      dir: "ltr",
      inputmode: "url",
      autocomplete: "url",
      autocapitalize: "off",
      autocorrect: "off",
      spellcheck: "false",
      "data-slot": "input",
    })
    .class(
      "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 flex h-9 w-full min-w-0 rounded-full border bg-transparent px-3 py-1 text-base transition-[color,box-shadow] outline-none focus-visible:ring-[3px] md:text-sm"
    )
    .value(value)
    .on("input", ({ value }) => Message.Input({ value }));
  return p.error
    ? input.attrs({
        "aria-invalid": "true",
        "aria-describedby": `${p.inputId}-error`,
      })
    : input;
}

const Editor = Html.component({
  name: "EditLink",
  model: Schema.Struct({ value: Schema.String }),
  props: Props,
  message: Message,
  events: Action,
}).make({
  init: ({ props }) => ({ value: props.url }),
  onPropsChange: (next, prev) =>
    next.open && !prev.open ? Message.Input({ value: next.url }) : undefined,
  update: {
    Input: ($, { value }) => {
      if ($.props.error) {
        $.emit(Action.ClearError());
      }
      return $.evolve({ value });
    },
    Submit: ($) =>
      $.props.open && !$.props.saving && $.model.value.trim()
        ? $.emit(Action.Save({ value: $.model.value }))
        : $.model,
    Close: ($) => $.emit(Action.Close()),
    Closed: ($) => $.emit(Action.Closed()),
  },
  view: (h, { value }) => {
    const p = h.props;
    return Dialog(h, {
      props: { open: p.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Message.Close(),
        Settled: ({ open }) => (open ? undefined : Message.Closed()),
      },
      view: (d) => {
        const button = h.button.attr("type", "button");
        const header = h.div
          .class("flex flex-col gap-2 text-center sm:text-left")
          .children(
            d
              .title(h.h2.class("pr-8 text-lg/none font-semibold"))
              .children(p.title),
            d
              .description(h.p.class("text-muted-foreground text-sm"))
              .children(p.description)
          );
        const field = h.div.class("space-y-2").children(
          h.label
            .attr("for", p.inputId)
            .class(
              "flex items-center gap-2 text-sm/none font-medium select-none"
            )
            .children(p.label),
          d.initialFocus(address(h, p, value)),
          p.error &&
            h.p
              .attrs({ id: `${p.inputId}-error`, role: "alert" })
              .class("text-destructive text-sm")
              .children(p.error)
        );
        const footer = h.div
          .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
          .children(
            d
              .close(button.class(buttonVariants({ variant: "outline" })))
              .children(p.cancel),
            h.button
              .attr("type", "submit")
              .class(buttonVariants())
              .disabled(p.saving || !value.trim())
              .children(p.save)
          );
        const form = h.form
          .attr("novalidate", "")
          .class("space-y-5")
          .on("submit", Message.Submit(), { preventDefault: true })
          .children(field, footer);
        const close = d
          .close(
            button
              .attr("aria-label", p.close)
              .class(
                "text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-3 right-3 flex size-7 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden"
              )
          )
          .children(Icon(h, X, { class: "size-4" }));
        const popup = d
          .popup(
            h.div
              .attr("data-slot", "dialog-content")
              .class(dialogPopup, "grid max-w-md gap-4 p-6")
          )
          .children(header, form, close);
        return h.div
          .class("contents")
          .children(
            d
              .portal(h.div)
              ?.children(
                d.backdrop(
                  h.div.class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
                ),
                d.viewport(h.div.class(dialogViewport)).children(popup)
              )
          );
      },
    });
  },
});

export function EditLinkDialog({
  card,
  onOpenChange,
  open,
}: EditLinkDialogProps) {
  return card ? (
    <EditLinkForm
      card={card}
      key={card.id}
      onDone={() => onOpenChange(false)}
      open={open}
    />
  ) : null;
}
function EditLinkForm({
  card,
  onDone,
  open,
}: {
  card: EditLinkTarget;
  onDone: () => void;
  open: boolean;
}) {
  const t = useTranslations("cards.editLink");
  const tc = useTranslations("common");
  const errors = useServerErrors();
  const restore = useDialogReturnFocus(open);
  const inputId = useId();
  const updateCardField = useUpdateCardField();
  const [error, setError] = useState<string | null>(null);
  const [save, isSaving] = useSingleFlight((value: string) => {
    const url = editedLinkUrl(value);
    if (!url) {
      setError(t("invalid"));
      return Effect.void;
    }
    if (url === card.url) {
      onDone();
      return Effect.void;
    }
    return updateCardField({ cardId: card.id, field: "url", value: url }).pipe(
      Effect.match({
        onFailure: (caught) => setError(errors.message(caught, t("failed"))),
        onSuccess: () => {
          toast.success(t("saved"));
          onDone();
        },
      })
    );
  });
  return (
    <EffectView
      component={Editor}
      onEmit={(event) => {
        if (event._tag === "Closed") {
          restore();
          return;
        }
        if (event._tag === "Save") {
          save(event.value);
          return;
        }
        setError(null);
        if (event._tag === "Close") {
          onDone();
        }
      }}
      props={{
        inputId,
        open,
        url: card.url,
        title: t("title"),
        description: t("description"),
        label: t("label"),
        error,
        save: isSaving ? tc("saving") : tc("save"),
        cancel: tc("cancel"),
        close: tc("close"),
        saving: isSaving,
      }}
    />
  );
}

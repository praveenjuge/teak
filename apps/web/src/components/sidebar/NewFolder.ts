import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { sidebarMenuItem } from "@/components/ui/sidebarParts";
import { dataOf } from "@/lib/appStore/store";
import { CreateFolder, Folders } from "@/lib/folderCommands";
import {
  FOLDER_NAME_INPUT_MAX_LENGTH,
  type FolderSummary,
  folderNameProblem,
} from "@/lib/folders";
import { I18n } from "@/lib/i18n";
import { translateServerMessage } from "@/lib/serverErrors";

const Message = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  Submitted: {},
  Focused: {},
  Blurred: {},
  Cancelled: {},
  Answered: { error: Schema.NullOr(Schema.String) },
});
/** `focused` is whether the keyboard was still in the row as it went. */
const Done = UiSchema.TaggedEnum({ Done: { focused: Schema.Boolean } });

const focus = Mount.make("FocusNewFolder", {}, (input: HTMLInputElement) =>
  Effect.sync(() => {
    input.focus();
    return Component.noop;
  })
);

const ERROR_ID = "new-folder-error";

/** The row a new folder is named in, at the end of the sidebar's folders. */
export const NewFolder = Html.component({
  name: "NewFolder",
  model: Schema.Struct({
    focused: Schema.Boolean,
    name: Schema.String,
    saving: Schema.Boolean,
    serverError: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Done,
  reads: { folders: Folders, i18n: I18n },
})
  .make({
    init: () => ({ focused: true, name: "", saving: false, serverError: null }),
    update: ($, message) => {
      const { focused, name, saving, serverError } = $.model;
      const trimmed = name.trim();
      const problem = folderNameProblem(
        dataOf($.reads.folders) as readonly FolderSummary[] | undefined,
        trimmed
      );
      const submit = (stays: boolean) =>
        problem || saving
          ? $.evolve({ focused: stays })
          : $.evolve({ focused: stays, saving: true }).run(
              CreateFolder.make({ name: trimmed })
            );
      switch (message._tag) {
        case "Typed":
          return $.evolve({ name: message.value, serverError: null });
        case "Submitted":
          return trimmed ? submit(focused) : $.emit(Done.Done({ focused }));
        case "Focused":
          return $.evolve({ focused: true });
        case "Blurred":
          if (!trimmed) {
            return $.emit(Done.Done({ focused: false }));
          }
          return serverError ? $.evolve({ focused: false }) : submit(false);
        case "Cancelled":
          return $.emit(Done.Done({ focused: true }));
        default:
          return message.error === null
            ? $.emit(Done.Done({ focused }))
            : $.evolve({ saving: false, serverError: message.error });
      }
    },
    view: (h, { name, saving, serverError }) => {
      const t = h.reads.i18n.t("sidebar.newFolder");
      const problem = saving
        ? null
        : folderNameProblem(
            dataOf(h.reads.folders) as readonly FolderSummary[] | undefined,
            name.trim()
          );
      const error = problem
        ? translateServerMessage(h.reads.i18n.t("errors"), problem)
        : serverError;
      return sidebarMenuItem(h).children(
        h.form
          .class(
            "bg-sidebar-accent/70 ring-sidebar-ring/40 flex h-7 items-center gap-2 rounded-md px-[9px] ring-1"
          )
          .on("submit", () => Message.Submitted(), { preventDefault: true })
          .children(
            h.span
              .attr("aria-hidden", "true")
              .class("flex size-3.5 shrink-0 items-center justify-center")
              .children(
                h.span.class(
                  "border-muted-foreground/50 inline-block size-[7px] shrink-0 rounded-full border-[1.5px]"
                )
              ),
            h.input
              .attrs({
                "aria-describedby": error ? ERROR_ID : undefined,
                "aria-invalid": error ? "true" : undefined,
                "aria-label": t("nameLabel"),
                autocomplete: "off",
                maxlength: String(FOLDER_NAME_INPUT_MAX_LENGTH),
                placeholder: t("placeholder"),
              })
              .class(
                "text-sidebar-foreground placeholder:text-sidebar-foreground/40 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              )
              .value(name)
              .on("input", ({ value }) => Message.Typed({ value }))
              .on("focus", () => Message.Focused())
              .on("blur", () => Message.Blurred())
              .on(
                "keydown",
                ({ key }) =>
                  key === "Escape" ? Message.Cancelled() : undefined,
                { preventDefault: true }
              )
              .onMount(focus())
          ),
        error &&
          h.p
            .attrs({ id: ERROR_ID, role: "alert" })
            .class(
              "text-destructive px-[9px] pt-1 pb-0.5 text-[11px] leading-snug"
            )
            .children(error)
      );
    },
  })
  .pipe(Component.provide(CreateFolder.layer));

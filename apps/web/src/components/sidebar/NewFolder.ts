import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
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
  Asked: {},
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

const nameInput = Html.ref("NewFolderName", "input");
const ERROR_ID = "new-folder-error";

/**
 * The row a new folder is named in, at the end of the sidebar's folders. The
 * next folder can be named while the last is saved: its name stays in the row.
 */
export const NewFolder = Html.component({
  name: "NewFolder",
  /** How often a new folder was asked for since the row opened. */
  props: Schema.Struct({ asked: Schema.Finite }),
  model: Schema.Struct({
    focused: Schema.Boolean,
    name: Schema.String,
    /** Whether `name` is saved as soon as `sent` is. */
    queued: Schema.Boolean,
    /** The name being saved. */
    sent: Schema.NullOr(Schema.String),
    serverError: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Done,
  reads: { folders: Folders, i18n: I18n },
})
  .make({
    init: () => ({
      focused: true,
      name: "",
      queued: false,
      sent: null,
      serverError: null,
    }),
    onPropsChange: (next, prev) =>
      next.asked > prev.asked ? Message.Asked() : undefined,
    update: ($, message) => {
      const { focused, name, queued, sent, serverError } = $.model;
      const trimmed = name.trim();
      const problem = folderNameProblem(
        dataOf($.reads.folders) as readonly FolderSummary[] | undefined,
        trimmed
      );
      const submit = (stays: boolean) =>
        problem || sent !== null
          ? $.evolve({ focused: stays, queued: sent !== null })
          : $.evolve({ focused: stays, sent: trimmed }).run(
              CreateFolder.make({ name: trimmed })
            );
      switch (message._tag) {
        case "Asked":
          return $.evolve({
            focused: true,
            name: trimmed === sent ? "" : name,
          }).run(HtmlCommand.focus(nameInput, () => Message.Focused()));
        case "Typed":
          return $.evolve({
            name: message.value,
            queued: false,
            serverError: null,
          });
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
          if (message.error !== null) {
            return $.evolve({
              name: name || (sent ?? ""),
              queued: false,
              sent: null,
              serverError: message.error,
            });
          }
          if (trimmed === sent) {
            return $.emit(Done.Done({ focused }));
          }
          return queued && !problem
            ? $.evolve({ queued: false, sent: trimmed }).run(
                CreateFolder.make({ name: trimmed })
              )
            : $.evolve({ queued: false, sent: null });
      }
    },
    view: (h, { name, sent, serverError }) => {
      const t = h.reads.i18n.t("sidebar.newFolder");
      const problem =
        name.trim() === sent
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
          .class("new-folder")
          .on("submit", () => Message.Submitted(), { preventDefault: true })
          .children(
            h.span
              .attr("aria-hidden", "true")
              .class("folder-row-icon")
              .children(h.span.class("new-folder-dot")),
            h.input
              .ref(nameInput)
              .attrs({
                "aria-describedby": error ? ERROR_ID : undefined,
                "aria-invalid": error ? "true" : undefined,
                "aria-label": t("nameLabel"),
                autocomplete: "off",
                maxlength: String(FOLDER_NAME_INPUT_MAX_LENGTH),
                placeholder: t("placeholder"),
              })
              .class("new-folder-input")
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
            .class("new-folder-error")
            .children(error)
      );
    },
  })
  .pipe(Component.provide(CreateFolder.layer));

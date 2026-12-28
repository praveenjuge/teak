import { IMPORT_PICKER_MODES } from "@teak/shared/files/importSources";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import { Collapsible } from "effect/ui/kit/Collapsible";
import * as UiSchema from "effect/ui/UiSchema";
import { ChevronRight, Copy, Download, FileText, Upload, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { spinner } from "../ui/parts";
import { makeSettingsSelect } from "./SettingsSelect";
import { dataRow } from "./settingsView";

const SourcePicker = makeSettingsSelect("SourcePicker", IMPORT_PICKER_MODES);
const fileInput = Html.ref("ImportFile", "input");
const CSV_EXAMPLE = [
  "url,title,tags,folder,note,created",
  'https://example.com,Example,"design, type",Work/Design,A note,2024-05-01',
].join("\n");

const optionalText = Schema.NullOr(Schema.String);
const Stage = UiSchema.TaggedEnum({
  Idle: {
    source: SourcePicker.props,
    file: Schema.String,
    hint: Schema.String,
    example: optionalText,
    orDrop: Schema.String,
    loading: Schema.Boolean,
    lastText: optionalText,
    lastHidden: Schema.Boolean,
    lastFile: optionalText,
  },
  Interrupted: { title: Schema.String, hint: Schema.String },
  Confirming: {
    name: Schema.String,
    description: Schema.String,
    cancel: Schema.String,
    confirm: Schema.String,
  },
  Running: {
    phase: Schema.String,
    percent: Schema.Number,
    upload: optionalText,
    background: optionalText,
    counts: Schema.Array(
      Schema.Struct({ destructive: Schema.Boolean, text: Schema.String })
    ),
  },
});
const Props = Schema.Struct({
  title: Schema.String,
  loading: Schema.String,
  stage: Stage,
  accept: Schema.String,
  fileLabel: Schema.String,
  choose: Schema.String,
  cancel: optionalText,
  failure: optionalText,
  stopped: Schema.String,
  samples: Schema.Array(
    Schema.Struct({ item: Schema.String, reason: Schema.String })
  ),
  failedItems: Schema.String,
  report: Schema.Boolean,
  copy: Schema.String,
  download: Schema.String,
});
// Keep files in transient events. Never serialize the upload into page state.
const actions = {
  Source: { value: Schema.Literals(IMPORT_PICKER_MODES) },
  Selected: { file: Schema.instanceOf(File) },
  Discard: {},
  Confirm: {},
  Cancel: {},
  CopyReport: {},
  DownloadReport: {},
};
export const ImportAction = UiSchema.TaggedEnum(actions);
const Message = UiSchema.TaggedEnum({
  ...actions,
  Choose: {},
  PickerShown: {},
  Drag: { active: Schema.Boolean },
  Example: { open: Schema.Boolean },
  Reset: {},
});
const Model = Schema.Struct({
  dragging: Schema.Boolean,
  example: Schema.Boolean,
});
type H = Html.H<typeof Message.Type>;
type P = typeof Props.Type;
type State = typeof Model.Type;
type Idle = Extract<typeof Stage.Type, { _tag: "Idle" }>;

function sourceHint(h: H, stage: Idle, open: boolean) {
  const { example } = stage;
  return h.div.children(
    h.p.class("text-muted-foreground text-xs leading-5").children(stage.hint),
    example &&
      Collapsible(h, {
        props: { open },
        onEmit: {
          Toggled: ({ open: next }) => Message.Example({ open: next }),
          Settled: () => undefined,
        },
        view: (c) =>
          c.root(h.div).children(
            c
              .trigger(
                h.button.class(
                  "group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-sm text-xs leading-5 outline-none focus-visible:ring-[3px]"
                )
              )
              .children(
                Icon(h, ChevronRight, {
                  class:
                    "size-3.5 transition-transform duration-200 ease-out group-data-panel-open:rotate-90",
                }),
                example
              ),
            c
              .panel(h.div)
              ?.children(
                h.pre
                  .class(
                    "bg-muted mt-1.5 overflow-x-auto rounded-lg px-3 py-2 font-mono text-xs leading-5"
                  )
                  .children(CSV_EXAMPLE)
              )
          ),
      })
  );
}

const button = (h: H, variant: "outline" | "default" | "ghost" = "outline") =>
  h.button
    .attrs({ type: "button", "data-slot": "button" })
    .class(buttonVariants({ variant, size: "sm" }));
const choose = (h: H, label: string) =>
  button(h).on("click", Message.Choose()).children(Icon(h, Upload), label);

function idle(h: H, p: P, stage: Idle, model: State) {
  const picker = SourcePicker.component(h, {
    props: stage.source,
    onEmit: ({ value }) => Message.Source({ value }),
  });
  return h.div
    .class("divide-y transition-colors", model.dragging && "bg-primary/5")
    .attr("data-no-drop", "")
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("dragenter", Message.Drag({ active: true }))
    .on("dragleave", Message.Drag({ active: false }))
    .on("drop", ({ files: [file] }) =>
      file ? Message.Selected({ file }) : Message.Drag({ active: false })
    )
    .children(
      dataRow(h, { label: stage.source.label, action: picker }),
      dataRow(h, {
        label: stage.file,
        description: sourceHint(h, stage, model.example),
        action: h.div
          .class("contents")
          .children(
            h.span
              .class(
                "text-muted-foreground text-xs max-sm:hidden pointer-coarse:hidden"
              )
              .children(stage.orDrop),
            choose(h, p.choose)
          ),
      }),
      stage.lastText !== null &&
        h.div
          .class(
            "text-muted-foreground flex min-w-0 items-center gap-2 px-4 py-2.5 text-xs leading-5"
          )
          .children(
            stage.loading && spinner(h, p.loading),
            h.span
              .class("min-w-0 break-words")
              .children(
                h.span
                  .class(stage.lastHidden && "invisible")
                  .children(stage.lastText),
                stage.lastFile &&
                  h.span.class("block break-words").children(stage.lastFile)
              )
          )
    );
}

function stageView(h: H, p: P, model: State) {
  const { stage } = p;
  switch (stage._tag) {
    case "Idle":
      return idle(h, p, stage, model);
    case "Interrupted":
      return dataRow(h, {
        label: stage.title,
        description: stage.hint,
        action: choose(h, p.choose),
      });
    case "Confirming":
      return dataRow(h, {
        icon: h.span
          .class(
            "bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-lg"
          )
          .children(Icon(h, FileText, { class: "size-4" })),
        label: h.span.class("block truncate").children(stage.name),
        description: stage.description,
        action: h.div
          .class("contents")
          .children(
            button(h).on("click", Message.Discard()).children(stage.cancel),
            button(h, "default")
              .on("click", Message.Confirm())
              .children(stage.confirm)
          ),
      });
    case "Running":
      return h.div.class("min-w-0 px-4 py-3 text-sm").children(
        h.div
          .attr("aria-live", "polite")
          .class("min-w-0 space-y-2.5 rounded-xl border p-4")
          .children(
            h.div
              .class("flex items-center gap-2")
              .children(
                spinner(h, p.loading),
                h.span.class("font-medium").children(stage.phase),
                stage.upload &&
                  h.span
                    .class("text-muted-foreground ml-auto")
                    .children(stage.upload)
              ),
            h.div
              .class("bg-muted h-1 overflow-hidden rounded-full")
              .children(
                h.div
                  .class(
                    "bg-primary h-full rounded-full transition-[width] duration-500"
                  )
                  .style({ width: `${String(stage.percent)}%` })
              ),
            stage.counts.length > 0 &&
              h.div
                .class("text-muted-foreground flex flex-wrap gap-x-3")
                .children(
                  stage.counts.map((count) =>
                    h.span
                      .class(count.destructive && "text-destructive")
                      .children(count.text)
                  )
                ),
            stage.background &&
              h.p.class("text-muted-foreground").children(stage.background)
          )
      );
    default:
      return null;
  }
}

function failures(h: H, p: P) {
  return (
    p.samples.length > 0 &&
    h.div.class("min-w-0 space-y-1.5 px-4 py-3 text-sm").children(
      h.div.class("font-medium").children(p.failedItems),
      h.ul.class("max-h-40 space-y-1.5 overflow-y-auto pr-1").children(
        p.samples.map(({ item, reason }) =>
          h.li.class("flex min-w-0 items-start gap-2").children(
            Icon(h, X, { class: "text-destructive mt-0.5 size-3.5 shrink-0" }),
            h.span.class("min-w-0").children(
              // Older reports already prefix the reason with the item label.
              !reason.startsWith(`${item} `) &&
                h.span.class("block break-words").children(item),
              h.span
                .class("text-muted-foreground block break-words")
                .children(reason)
            )
          )
        )
      )
    )
  );
}

const initial = { dragging: false, example: false };
export const ImportView = Html.component({
  name: "ImportView",
  props: Props,
  model: Model,
  message: Message,
  events: ImportAction,
}).make({
  init: () => initial,
  onPropsChange: (next, previous) =>
    next.stage._tag === previous.stage._tag ? undefined : Message.Reset(),
  update: ($, message) => {
    switch (message._tag) {
      case "Reset":
        return initial;
      case "Choose":
        return $.run(
          HtmlCommand.showPicker(fileInput, () => Message.PickerShown())
        );
      case "PickerShown":
        return $.model;
      case "Drag":
        return $.evolve({ dragging: message.active });
      case "Example":
        return $.evolve({ example: message.open });
      case "Source":
        return $.set(initial).emit(message);
      case "Selected":
        return $.evolve({ dragging: false }).emit(message);
      default:
        return $.emit(message);
    }
  },
  view: (h, model) => {
    const p = h.props;
    const input = h.input
      .ref(fileInput)
      .attrs({ type: "file", accept: p.accept, "aria-label": p.fileLabel })
      .class("hidden")
      .value("")
      .on("change", ({ files: [file] }) =>
        file ? Message.Selected({ file }) : undefined
      );
    return h.section
      .attrs({
        id: "import",
        "data-slot": "settings-section",
        "aria-labelledby": "import-title",
      })
      .class("scroll-mt-20 space-y-2")
      .children(
        h.div
          .class(
            "flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1"
          )
          .children(
            h.h3
              .attr("id", "import-title")
              .class("text-muted-foreground text-[13px] leading-5 font-medium")
              .children(p.title)
          ),
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(
            stageView(h, p, model),
            (p.stage._tag === "Idle" || p.stage._tag === "Interrupted") &&
              input,
            p.cancel &&
              h.div
                .class("flex justify-end px-4 py-2.5")
                .children(
                  button(h, "ghost")
                    .on("click", Message.Cancel())
                    .children(p.cancel)
                ),
            p.failure &&
              h.div
                .class(
                  "bg-destructive/2 text-destructive min-w-0 px-4 py-3 text-sm"
                )
                .children(
                  h.div.class("font-medium").children(p.stopped),
                  h.p.class("mt-1 break-words").children(p.failure)
                ),
            failures(h, p),
            p.report &&
              h.div
                .class("flex min-w-0 flex-wrap justify-end gap-2 px-4 py-2.5")
                .children(
                  button(h)
                    .class("min-w-0")
                    .on("click", Message.CopyReport())
                    .children(Icon(h, Copy), p.copy),
                  button(h)
                    .class("min-w-0")
                    .on("click", Message.DownloadReport())
                    .children(Icon(h, Download), p.download)
                )
          )
      );
  },
});
export { Stage };

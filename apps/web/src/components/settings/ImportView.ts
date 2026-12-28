import "./settings.css";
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
    h.p.class("connection-detail").children(stage.hint),
    example &&
      Collapsible(h, {
        props: { open },
        onEmit: {
          Toggled: ({ open: next }) => Message.Example({ open: next }),
          Settled: () => undefined,
        },
        view: (c) =>
          c.root(h.div).children(
            c.trigger(h.button.class("import-hint")).children(
              Icon(h, ChevronRight, {
                class: "import-hint-icon",
              }),
              example
            ),
            c
              .panel(h.div)
              ?.children(
                h.pre.class("import-hint-sample").children(CSV_EXAMPLE)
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
    .class("import-idle", model.dragging && "import-idle-drop")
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
          .class("no-box")
          .children(
            h.span.class("import-drop-hint").children(stage.orDrop),
            choose(h, p.choose)
          ),
      }),
      stage.lastText !== null &&
        h.div
          .class("import-notes")
          .children(
            stage.loading && spinner(h, p.loading),
            h.span
              .class("settings-nav-label")
              .children(
                h.span
                  .class(stage.lastHidden && "unseen")
                  .children(stage.lastText),
                stage.lastFile &&
                  h.span.class("import-note-text").children(stage.lastFile)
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
          .class("import-stage-icon")
          .children(Icon(h, FileText, { class: "icon-md" })),
        label: h.span.class("import-stage-label").children(stage.name),
        description: stage.description,
        action: h.div
          .class("no-box")
          .children(
            button(h).on("click", Message.Discard()).children(stage.cancel),
            button(h, "default")
              .on("click", Message.Confirm())
              .children(stage.confirm)
          ),
      });
    case "Running":
      return h.div.class("import-stage").children(
        h.div
          .attr("aria-live", "polite")
          .class("import-stage-card")
          .children(
            h.div
              .class("row")
              .children(
                spinner(h, p.loading),
                h.span.class("medium").children(stage.phase),
                stage.upload &&
                  h.span.class("muted push-right").children(stage.upload)
              ),
            h.div
              .class("import-progress")
              .children(
                h.div
                  .class("import-progress-bar")
                  .style({ width: `${String(stage.percent)}%` })
              ),
            stage.counts.length > 0 &&
              h.div
                .class("import-counts")
                .children(
                  stage.counts.map((count) =>
                    h.span
                      .class(count.destructive && "danger")
                      .children(count.text)
                  )
                ),
            stage.background && h.p.class("muted").children(stage.background)
          )
      );
    default:
      return null;
  }
}

function failures(h: H, p: P) {
  return (
    p.samples.length > 0 &&
    h.div.class("import-failures").children(
      h.div.class("medium").children(p.failedItems),
      h.ul.class("import-failure-list").children(
        p.samples.map(({ item, reason }) =>
          h.li.class("import-failure").children(
            Icon(h, X, { class: "import-failure-icon" }),
            h.span.class("can-shrink").children(
              // Older reports already prefix the reason with the item label.
              !reason.startsWith(`${item} `) &&
                h.span.class("import-note-text").children(item),
              h.span.class("import-failure-reason").children(reason)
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
      .class("not-shown")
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
      .class("plan-upgrade")
      .children(
        h.div
          .class("plan-caption")
          .children(
            h.h3
              .attr("id", "import-title")
              .class("plan-caption-title")
              .children(p.title)
          ),
        h.div
          .attr("data-slot", "settings-group")
          .class("settings-group")
          .children(
            stageView(h, p, model),
            (p.stage._tag === "Idle" || p.stage._tag === "Interrupted") &&
              input,
            p.cancel &&
              h.div
                .class("import-again")
                .children(
                  button(h, "ghost")
                    .on("click", Message.Cancel())
                    .children(p.cancel)
                ),
            p.failure &&
              h.div
                .class("import-error")
                .children(
                  h.div.class("medium").children(p.stopped),
                  h.p.class("import-error-text").children(p.failure)
                ),
            failures(h, p),
            p.report &&
              h.div
                .class("import-actions")
                .children(
                  button(h)
                    .class("can-shrink")
                    .on("click", Message.CopyReport())
                    .children(Icon(h, Copy), p.copy),
                  button(h)
                    .class("can-shrink")
                    .on("click", Message.DownloadReport())
                    .children(Icon(h, Download), p.download)
                )
          )
      );
  },
});
export { Stage };

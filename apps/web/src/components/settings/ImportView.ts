import "./settings.css";
import { IMPORT_PICKER_MODES } from "@teak/shared/files/importSources";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import { Collapsible } from "effect/ui/kit/Collapsible";
import * as UiSchema from "effect/ui/UiSchema";
import { ChevronRight, Copy, Download, Upload, X } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { focusOnceLost } from "@/lib/returnFocus";
import { spinner } from "../ui/parts";
import { makeSettingsSelect } from "./SettingsSelect";
import { type InitialFocus, settingsDialog } from "./settingsDialog";
import { dataRow } from "./settingsView";

const SourcePicker = makeSettingsSelect("SourcePicker", IMPORT_PICKER_MODES);
const fileInput = Html.ref("ImportFile", "input");
const NOW_ATTRIBUTE = "data-import-now";
/** The dialog's "Choose file", then the dialog itself, had the focus and went. */
const FocusNow = Command.make("FocusImportNow", { mode: "switch" }, () =>
  focusOnceLost(() =>
    document.querySelector<HTMLElement>(`[${NOW_ATTRIBUTE}]`)
  ).pipe(Effect.as({ _tag: "Moved" } as const))
);
const CSV_EXAMPLE = [
  "url,title,tags,folder,note,created",
  'https://example.com,Example,"design, type",Work/Design,A note,2024-05-01',
].join("\n");

const optionalText = Schema.NullOr(Schema.String);
const Stage = UiSchema.TaggedEnum({
  Idle: {
    source: SourcePicker.props,
    hint: Schema.String,
    example: optionalText,
    orDrop: Schema.String,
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
  region: Schema.String,
  title: Schema.String,
  /** The last import, or what importing is for. */
  summary: Schema.String,
  /** Holds its place until the browser's clock is known. */
  summaryHidden: Schema.Boolean,
  start: Schema.String,
  close: Schema.String,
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
  Open: {},
  Close: {},
  Moved: {},
  Drag: { active: Schema.Boolean },
  Example: { open: Schema.Boolean },
  Reset: { left: Schema.NullOr(Stage.cases.Confirming) },
});
const Model = Schema.Struct({
  dragging: Schema.Boolean,
  example: Schema.Boolean,
  /** The file just started or put back, shown while the dialog closes. */
  left: Schema.NullOr(Stage.cases.Confirming),
  open: Schema.Boolean,
});
type H = Html.H<typeof Message.Type>;
type P = typeof Props.Type;
type State = typeof Model.Type;
type Idle = Extract<typeof Stage.Type, { _tag: "Idle" }>;
type Confirming = Extract<typeof Stage.Type, { _tag: "Confirming" }>;

function csvExample(h: H, { example }: Idle, open: boolean) {
  return (
    example &&
    Collapsible(h, {
      props: { open },
      onEmit: {
        Toggled: ({ open: next }) => Message.Example({ open: next }),
        Settled: () => undefined,
      },
      view: (c) =>
        c
          .root(h.div)
          .children(
            c
              .trigger(h.button.class("import-hint"))
              .children(
                Icon(h, ChevronRight, { class: "import-hint-icon" }),
                example
              ),
            c
              .panel(h.div)
              ?.children(
                h.pre
                  .attr("tabindex", "0")
                  .class("import-hint-sample")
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

/** Takes files dropped anywhere on it. */
const dropZone = (h: H) =>
  h.div
    .attr("data-no-drop", "")
    .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
    .on("dragenter", Message.Drag({ active: true }))
    .on("dragleave", Message.Drag({ active: false }))
    .on("drop", ({ files: [file] }) =>
      file ? Message.Selected({ file }) : Message.Drag({ active: false })
    );

function picking(
  h: H,
  p: P,
  stage: Idle,
  model: State,
  initialFocus: InitialFocus
) {
  return h.div.class("import-pick").children(
    h.div.class("import-source").children(
      h.span.class("settings-field-label").children(stage.source.label),
      SourcePicker.component(h, {
        props: stage.source,
        onEmit: ({ value }) => Message.Source({ value }),
      })
    ),
    dropZone(h)
      .class("import-drop", model.dragging && "import-drop-over")
      .children(
        h.span
          .attr("aria-hidden", "true")
          .class("import-drop-icon")
          .children(Icon(h, Upload, { class: "icon-md" })),
        h.p
          .class("import-drop-title")
          .children(
            initialFocus(h.button.attr("type", "button"))
              .class("import-choose")
              .on("click", Message.Choose())
              .children(p.choose),
            " ",
            h.span.class("import-drop-or").children(stage.orDrop)
          ),
        h.p.class("settings-detail import-drop-hint").children(stage.hint)
      ),
    csvExample(h, stage, model.example)
  );
}

function confirming(h: H, stage: Confirming, initialFocus: InitialFocus) {
  return [
    h.div
      .class("settings-dialog-body")
      .children(
        h.div
          .class("import-file")
          .children(
            h.p.class("import-stage-label").children(stage.name),
            h.p.class("settings-detail").children(stage.description)
          )
      ),
    h.div
      .class("settings-dialog-footer")
      .children(
        button(h).on("click", Message.Discard()).children(stage.cancel),
        initialFocus(button(h, "default").attr(NOW_ATTRIBUTE, ""))
          .on("click", Message.Confirm())
          .children(stage.confirm)
      ),
  ];
}

function importDialog(h: H, p: P, model: State) {
  const { stage } = p;
  const asked = stage._tag === "Confirming" ? stage : model.left;
  return settingsDialog(
    h,
    {
      open: model.open || stage._tag === "Confirming",
      title: p.title,
      closeLabel: p.close,
    },
    { close: () => Message.Close() },
    (initialFocus) => {
      if (asked) {
        return confirming(h, asked, initialFocus);
      }
      return stage._tag === "Idle" && picking(h, p, stage, model, initialFocus);
    }
  );
}

function stageView(h: H, p: P) {
  const { stage } = p;
  switch (stage._tag) {
    case "Idle":
    case "Confirming":
      return dropZone(h).children(
        dataRow(h, {
          label: p.title,
          description: h.span
            .class(p.summaryHidden && "unseen")
            .children(p.summary),
          action: button(h)
            .attr(NOW_ATTRIBUTE, "")
            .on("click", Message.Open())
            .children(p.start),
        })
      );
    case "Interrupted":
      return dataRow(h, {
        label: stage.title,
        description: stage.hint,
        action: choose(h, p.choose),
      });
    case "Running":
      return h.div.class("import-stage").children(
        h.div
          .attrs({
            "aria-live": "polite",
            tabindex: "-1",
            [NOW_ATTRIBUTE]: "",
          })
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

const initial = { dragging: false, example: false, left: null, open: false };
export const ImportView = Html.component({
  name: "ImportView",
  props: Props,
  model: Model,
  message: Message,
  events: ImportAction,
}).make({
  init: () => initial,
  onPropsChange: (next, previous) =>
    next.stage._tag === previous.stage._tag
      ? undefined
      : Message.Reset({
          left: previous.stage._tag === "Confirming" ? previous.stage : null,
        }),
  update: ($, message) => {
    switch (message._tag) {
      case "Reset": {
        const reset = $.set({ ...initial, left: message.left });
        return $.props.stage._tag === "Confirming" || message.left
          ? reset.run(FocusNow.make({}))
          : reset;
      }
      case "Open":
        return $.set({ ...initial, open: true });
      case "Close":
        return $.props.stage._tag === "Confirming"
          ? $.emit(ImportAction.Discard())
          : $.evolve({ open: false });
      case "Choose":
        return $.run(HtmlCommand.showPicker(fileInput, () => Message.Moved()));
      case "Moved":
        return $.model;
      case "Drag":
        return $.evolve({ dragging: message.active });
      case "Example":
        return $.evolve({ example: message.open });
      case "Source":
        return $.evolve({ example: false }).emit(message);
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
        "aria-label": p.region,
      })
      .class("settings-section settings-lines")
      .children(
        stageView(h, p),
        (p.stage._tag === "Idle" || p.stage._tag === "Interrupted") && input,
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
        importDialog(h, p, model),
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
      );
  },
});
export { Stage };

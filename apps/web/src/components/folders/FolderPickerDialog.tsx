import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { EffectView } from "@/components/ui/EffectView";
import { I18n } from "@/lib/i18n";
import { FolderChooser } from "./FolderChooser";

const Event = UiSchema.TaggedEnum({
  Chose: { id: Schema.String, name: Schema.String },
  Close: {},
});

/** Picks the folder to add or move the selected cards to. */
const FolderPicker = Html.component({
  name: "FolderPicker",
  model: Schema.Null,
  props: Schema.Struct({
    count: Schema.Number,
    except: Schema.NullOr(Schema.String),
    mode: Schema.Literals(["add", "move"]),
  }),
  message: Event,
  events: Event,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { count, except, mode } = h.props;
    const t = h.reads.i18n.t("folders.picker");
    return FolderChooser(h, {
      props: {
        checked: null,
        description: t("description"),
        error: null,
        except,
        title: t(mode === "add" ? "addTitle" : "moveTitle", { count }),
      },
      onEmit: {
        Chose: ({ id, name }) => Event.Chose({ id, name }),
        Close: () => Event.Close(),
      },
    });
  },
});

export function FolderPickerDialog({
  excludeFolderId,
  mode,
  onOpenChange,
  onPick,
  open,
  selectedCount,
}: {
  excludeFolderId?: string;
  mode: "add" | "move";
  onOpenChange: (open: boolean) => void;
  onPick: (folder: { id: string; name: string }) => void;
  open: boolean;
  selectedCount: number;
}) {
  return open ? (
    <EffectView
      component={FolderPicker}
      onEmit={(event) => {
        onOpenChange(false);
        if (event._tag === "Chose") {
          onPick({ id: event.id, name: event.name });
        }
      }}
      props={{ count: selectedCount, except: excludeFolderId ?? null, mode }}
    />
  ) : null;
}

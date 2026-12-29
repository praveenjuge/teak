import "./settings.css";
import type { V1Result } from "@teak/api/operations";
import type { TeakTranslator } from "@teak/shared/i18n";
import { API_KEY_NAME_MAX_LENGTH } from "@teak/shared/account/apiKeyName";
import { Context, Data, Effect, Layer, Redacted, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Copy, RotateCw, Trash } from "vadivam";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { shareQuery, writer } from "@/lib/appStore/ui";
import { writeClipboardText } from "@/lib/clipboard";
import { clock } from "@/lib/clock";
import { I18n, type Translations } from "@/lib/i18n";
import { accountQueries } from "@/lib/queries/account";
import { buttonVariants } from "../ui/buttonVariants";
import { Confirmation } from "../ui/Confirmation";
import { Icon } from "../ui/Icon";
import { inputClass } from "../ui/partStyles";
import { spinner } from "../ui/parts";
import { type InitialFocus, settingsDialog } from "./settingsDialog";
import { listSkeleton, neighborOf, settingsList } from "./settingsView";
import "@/lib/settingsEnglish";

const API_DOCS_URL = "https://teakvault.com/docs/api";
const UNNAMED = ["", "API Keys", "Default API key"];

export const ApiKeys = shareQuery("ApiKeys", accountQueries.apiKeys());
type ApiKey = V1Result<"listApiKeys">["items"][number];

interface Reveal {
  readonly id: string;
  readonly secret: Redacted.Redacted<string>;
}

/**
 * A new key's secret, until its dialog closes. It stays out of the Model: the
 * server sends a component's Model to the browser, and history keeps it.
 */
const revealAtom = Atom.make<Reveal | null>(null);
const Revealed = UiAtom.share(revealAtom, { name: "RevealedApiKey" });

const Feedback = Schema.Literals([
  "allRevoked",
  "copyFailed",
  "keyCopied",
  "keyRevoked",
  "revokingRemaining",
  "updateFailed",
]);
const FAILURES: readonly (typeof Feedback.Type)[] = [
  "copyFailed",
  "updateFailed",
];

const Asked = UiSchema.TaggedEnum({
  Revoke: { id: Schema.String, key: Schema.String },
  Rotate: { id: Schema.String, key: Schema.String },
  RevokeAll: {},
});

/** A key made in place of `old`. Never its secret: it goes in the Model. */
const Replacement = Schema.Struct({
  old: Schema.String,
  id: Schema.String,
  keyPrefix: Schema.String,
  createdAt: Schema.Finite,
});

const Message = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  SubmittedName: {},
  OpenedDialog: {},
  ClosedDialog: {},
  DialogGone: {},
  FocusedReveal: {},
  ClickedCopy: {},
  Copied: { feedback: Feedback },
  ClickedAsk: { asked: Asked },
  Cancelled: {},
  Confirmed: {},
  Created: {},
  Rotated: { made: Replacement },
  Revoked: { id: Schema.String },
  RevokedAll: { hasMore: Schema.Boolean },
  Failed: {},
  Moved: {},
  Ticked: {},
});

class NoSecret extends Data.TaggedError("NoSecret") {}

class Secrets extends Context.Service<Secrets>()("settings/ApiKeySecrets", {
  make: Effect.map(AtomRegistry.AtomRegistry, (registry) => ({
    copy: Effect.gen(function* () {
      const shown = registry.get(revealAtom);
      if (!shown) {
        return yield* new NoSecret();
      }
      yield* writeClipboardText(Redacted.value(shown.secret));
    }),
    hide: Effect.sync(() => registry.set(revealAtom, null)),
    show: (made: { id: string; key: string }) =>
      made.key
        ? Effect.sync(() =>
            registry.set(revealAtom, {
              id: made.id,
              secret: Redacted.make(made.key),
            })
          )
        : Effect.fail(new NoSecret()),
  })),
}) {
  static readonly layer = Layer.effect(this, this.make);
}

const failed = () => Message.Failed();

class CreateKey extends Command.Service<CreateKey>()("settings/CreateKey", {
  args: { name: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const send = yield* writer(v1Mutation("createApiKey"));
      return ({ name }) =>
        send({ body: { name: name.trim() || "Default API key" } }).pipe(
          Effect.flatMap(secrets.show),
          Effect.match({
            onSuccess: () => Message.Created(),
            onFailure: failed,
          })
        );
    })
  );
}

class RotateKey extends Command.Service<RotateKey>()("settings/RotateKey", {
  args: { id: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      const send = yield* writer(v1Mutation("rotateApiKey"));
      return ({ id }) =>
        send({ params: { keyId: id } }).pipe(
          Effect.tap(secrets.show),
          Effect.match({
            onSuccess: ({ id: newId, keyPrefix, createdAt }) =>
              Message.Rotated({
                made: { old: id, id: newId, keyPrefix, createdAt },
              }),
            onFailure: failed,
          })
        );
    })
  );
}

class RevokeKey extends Command.Service<RevokeKey>()("settings/RevokeKey", {
  args: { id: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const send = yield* writer(v1Mutation("revokeApiKey"));
      return ({ id }) =>
        send({ params: { keyId: id } }).pipe(
          Effect.match({
            onSuccess: () => Message.Revoked({ id }),
            onFailure: failed,
          })
        );
    })
  );
}

class RevokeAllKeys extends Command.Service<RevokeAllKeys>()(
  "settings/RevokeAllKeys",
  {
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const send = yield* writer(v1Mutation("revokeAllApiKeys"));
      return () =>
        send({}).pipe(
          Effect.match({
            onSuccess: ({ hasMore }) => Message.RevokedAll({ hasMore }),
            onFailure: failed,
          })
        );
    })
  );
}

class CopyKey extends Command.Service<CopyKey>()("settings/CopyKey", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Secrets,
      (secrets) => () =>
        secrets.copy.pipe(
          Effect.match({
            onSuccess: () => Message.Copied({ feedback: "keyCopied" }),
            onFailure: () => Message.Copied({ feedback: "copyFailed" }),
          })
        )
    )
  );
}

class HideKey extends Command.Service<HideKey>()("settings/HideKey", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Secrets,
      (secrets) => () => Effect.as(secrets.hide, Message.Moved())
    )
  );
}

const createButton = Html.ref("CreateKey", "button");
const rotateButton = Html.ref("RotateKey", "button");
const revokeButton = Html.ref("RevokeKey", "button");
const revealField = Html.ref("RevealedKey", "input");

const Model = Schema.Struct({
  /** What is being written: `create`, `all`, or a key's id. */
  busy: Schema.NullOr(Schema.String),
  asked: Schema.NullOr(Asked),
  asking: Schema.Boolean,
  feedback: Schema.NullOr(Feedback),
  /** The server's time zone isn't the browser's: dates wait for the page. */
  live: Schema.Boolean,
  name: Schema.String,
  /** The dialog that names a key, then shows its secret. */
  dialog: Schema.Struct({
    open: Schema.Boolean,
    /** The key made in place of another; null for a new one. */
    rotated: Schema.NullOr(Schema.String),
    step: Schema.Literals(["name", "key"]),
  }),
  /** The key whose row focus goes to once `busy` is revoked. */
  next: Schema.NullOr(Schema.String),
  /** Regenerated here, so shown at once, before the list is read again. */
  replaced: Schema.Array(Replacement),
  /** Revoked here, so gone at once, before the list is read again. */
  revoked: Schema.Array(Schema.String),
});
type Model = typeof Model.Type;
type H = Html.H<typeof Message.Type>;

const visibleName = (name: string) =>
  UNNAMED.includes(name.trim()) ? null : name.trim();

const keysLeft = (
  keys: readonly ApiKey[] | undefined,
  { replaced, revoked }: Pick<Model, "replaced" | "revoked">
) => {
  if (!keys) {
    return;
  }
  // In order, so a key regenerated twice ends as its latest.
  const now = replaced.reduce(
    (list, { old, id, keyPrefix, createdAt }) =>
      list.some((key) => key.id === id)
        ? list.filter((key) => key.id !== old)
        : list.map((key) =>
            key.id === old
              ? {
                  ...key,
                  id,
                  keyPrefix,
                  createdAt,
                  status: "active" as const,
                  maskedKey: key.maskedKey.replace(key.keyPrefix, keyPrefix),
                }
              : key
          ),
    keys
  );
  return now.filter(({ id }) => !revoked.includes(id));
};

const confirmCopy = (
  asked: typeof Asked.Type,
  t: TeakTranslator<"settings.apiKeys">
) =>
  Asked.match(asked, {
    Revoke: ({ key }) => ({
      title: t("revokeTitle"),
      description: t("revokeDescription", { key }),
      confirmLabel: t("revokeConfirm"),
    }),
    Rotate: ({ key }) => ({
      title: t("regenerateTitle"),
      description: t("regenerateDescription", { key }),
      confirmLabel: t("regenerateConfirm"),
    }),
    RevokeAll: () => ({
      title: t("revokeAllTitle"),
      description: t("revokeAllDescription"),
      confirmLabel: t("revokeAllConfirm"),
    }),
  });

const writeOf = Asked.match({
  Revoke: ({ id }) => RevokeKey.make({ id }),
  Rotate: ({ id }) => RotateKey.make({ id }),
  RevokeAll: () => RevokeAllKeys.make(),
});

const plainButton = (h: H) =>
  h.button.attrs({ type: "button", "data-slot": "button" });

/** What keys are for, with its link to the API docs. */
function about(h: H, { t: translations }: Translations) {
  const [before, link = "", after = ""] = translations("settings.integrations")
    .markup("apiDescription", { link: (text) => `{link}${text}{link}` })
    .split("{link}");
  return [
    before,
    h.a
      .attrs({ href: API_DOCS_URL, rel: "noopener", target: "_blank" })
      .class("api-keys-docs")
      .children(link),
    after,
  ];
}

function feedbackNote(
  h: H,
  feedback: typeof Feedback.Type,
  t: TeakTranslator<"settings.apiKeys">
) {
  const failure = FAILURES.includes(feedback);
  return h.p
    .attr("role", failure ? "alert" : "status")
    .class(failure && "danger")
    .children(t(feedback));
}

function nameStep(
  h: H,
  { busy, feedback, name }: Model,
  i18n: Translations,
  initialFocus: InitialFocus
) {
  const t = i18n.t("settings.apiKeys");
  return [
    h.div.class("settings-dialog-body").children(
      h.label
        .attrs({ for: "api-key-name", "data-slot": "label" })
        .class("settings-field-label")
        .children(t("nameLabel")),
      initialFocus(
        h.input.attrs({
          id: "api-key-name",
          "data-slot": "input",
          autocomplete: "off",
          maxlength: String(API_KEY_NAME_MAX_LENGTH),
          placeholder: t("namePlaceholder"),
        })
      )
        .class(inputClass)
        .value(name)
        .on("input", ({ value }) => Message.UpdatedName({ value }))
        .on(
          "keydown",
          ({ key, composing }) =>
            key === "Enter" && !composing ? Message.SubmittedName() : undefined,
          { preventDefault: true }
        ),
      feedback &&
        h.div.class("settings-detail").children(feedbackNote(h, feedback, t))
    ),
    h.div.class("settings-dialog-footer").children(
      plainButton(h)
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .disabled(busy !== null)
        .on("click", Message.ClosedDialog())
        .children(i18n.t("common")("cancel")),
      plainButton(h)
        .class(buttonVariants({ size: "sm" }))
        .disabled(busy !== null)
        .on("click", Message.SubmittedName())
        .children(
          busy === "create" && spinner(h, i18n.t("ui")("loading")),
          t("createKey")
        )
    ),
  ];
}

function keyStep(
  h: H,
  { secret }: Reveal,
  { feedback }: Model,
  { t: translations }: Translations,
  initialFocus: InitialFocus
) {
  const t = translations("settings.apiKeys");
  const common = translations("common");
  return [
    h.div.class("settings-dialog-body").children(
      h.div.class("row-gap").children(
        initialFocus(
          h.input.ref(revealField).attrs({
            "aria-label": t("newKeyLabel"),
            "data-slot": "input",
            readonly: "",
            autocomplete: "off",
          })
        )
          .class(inputClass, "api-key-new-value")
          .value(Redacted.value(secret))
          .on("focus", Message.FocusedReveal()),
        plainButton(h)
          .class(buttonVariants({ variant: "outline" }))
          .on("click", Message.ClickedCopy())
          .children(Icon(h, Copy), common("copy"))
      ),
      feedback &&
        h.div.class("settings-detail").children(feedbackNote(h, feedback, t))
    ),
    h.div.class("settings-dialog-footer").children(
      plainButton(h)
        .class(buttonVariants({ size: "sm" }))
        .on("click", Message.ClosedDialog())
        .children(common("done"))
    ),
  ];
}

function keyDialog(
  h: H,
  model: Model,
  reveal: Reveal | null,
  i18n: Translations
) {
  const t = i18n.t("settings.apiKeys");
  const { open, rotated, step } = model.dialog;
  const naming = step === "name";
  return settingsDialog(
    h,
    {
      open,
      title: t(naming ? "createKey" : "copyNewKey"),
      description: naming
        ? about(h, i18n)
        : t(rotated ? "keyRegenerated" : "keyCreated"),
      closeLabel: i18n.t("common")("close"),
      keepOpen: !naming,
    },
    { close: () => Message.ClosedDialog(), closed: Message.DialogGone() },
    (initialFocus) =>
      naming
        ? nameStep(h, model, i18n, initialFocus)
        : reveal && keyStep(h, reveal, model, i18n, initialFocus)
  );
}

function keyRow(
  h: H,
  { id, name: givenName, maskedKey, createdAt, status }: ApiKey,
  { busy, live }: Model,
  { intl, t: translations }: Translations
) {
  const t = translations("settings.apiKeys");
  const date = live
    ? new Intl.DateTimeFormat(intl, { dateStyle: "medium" }).format(createdAt)
    : null;
  const name = visibleName(givenName);
  const identity = [name, maskedKey, date && t("identityCreated", { date })]
    .filter(Boolean)
    .join(", ");
  const key = name ?? maskedKey;
  const action = (label: string, title: string) =>
    h.button
      .attrs({
        "aria-label": label,
        title,
        type: "button",
        "data-slot": "button",
      })
      .disabled(busy !== null)
      .class(buttonVariants({ size: "icon", variant: "ghost" }));
  const summary = h.div
    .class("grows")
    .children(
      h.p.class(name ? "row-title" : "api-key-masked").children(key),
      h.p
        .class("settings-detail api-key-detail")
        .children(
          name && h.span.class("api-key-masked").children(maskedKey),
          h.span.children(date ? t("created", { date }) : "\u00a0")
        )
    );
  return h.li
    .key(id)
    .class("api-key-row")
    .children(
      summary,
      h.div.class("api-key-actions").children(
        (status === "active" || status === "disabled") &&
          action(t("regenerateLabel", { identity }), t("regenerateKey"))
            .ref(rotateButton.at(id))
            .on(
              "click",
              Message.ClickedAsk({ asked: Asked.Rotate({ id, key }) })
            )
            .children(
              busy === id
                ? spinner(h, translations("ui")("loading"))
                : Icon(h, RotateCw)
            ),
        action(t("revokeLabel", { identity }), t("revokeKey"))
          .ref(revokeButton.at(id))
          .on("click", Message.ClickedAsk({ asked: Asked.Revoke({ id, key }) }))
          .children(Icon(h, Trash))
      )
    );
}

/** API keys: make one, see its secret once, regenerate or revoke it. */
export const ApiKeysSection = Html.component({
  name: "ApiKeys",
  model: Model,
  message: Message,
  reads: { i18n: I18n, keys: ApiKeys, reveal: Revealed },
})
  .make({
    init: () => ({
      busy: null,
      asked: null,
      asking: false,
      feedback: null,
      dialog: { open: false, rotated: null, step: "name" },
      live: false,
      name: "",
      next: null,
      replaced: [],
      revoked: [],
    }),
    update: {
      UpdatedName: ($, { value }) => $.evolve({ name: value }),
      SubmittedName: ($) =>
        $.model.busy === null && dataOf($.reads.keys)
          ? $.evolve({ busy: "create", feedback: null }).run(
              CreateKey.make({ name: $.model.name })
            )
          : $.model,
      OpenedDialog: ($) =>
        $.model.busy === null && dataOf($.reads.keys)
          ? $.evolve({
              dialog: { open: true, rotated: null, step: "name" },
              feedback: null,
              name: "",
            })
          : $.model,
      // A key that is being made has to be shown.
      ClosedDialog: ($) =>
        $.model.busy === "create"
          ? $.model
          : $.evolve({
              dialog: (dialog) => ({ ...dialog, open: false }),
              feedback: null,
            }),
      DialogGone: ($) => {
        const { open, rotated } = $.model.dialog;
        if (open) {
          return $.model;
        }
        const gone = $.run(HideKey.make());
        // The button that asked went with the key it replaced.
        return rotated
          ? gone.run(
              HtmlCommand.focus(rotateButton.at(rotated), () => Message.Moved())
            )
          : gone;
      },
      FocusedReveal: ($) =>
        $.run(HtmlCommand.select(revealField, () => Message.Moved())),
      ClickedCopy: ($) => $.run(CopyKey.make()),
      Copied: ($, { feedback }) => $.evolve({ feedback }),
      // `asked` outlives `asking`, so the closing dialog keeps its words.
      ClickedAsk: ($, { asked }) =>
        $.model.busy === null ? $.evolve({ asked, asking: true }) : $.model,
      Cancelled: ($) => $.evolve({ asking: false }),
      Confirmed: ($) => {
        const { asked, asking, busy } = $.model;
        if (!(asked && asking) || busy !== null) {
          return $.model;
        }
        const id = asked._tag === "RevokeAll" ? "all" : asked.id;
        const keys = keysLeft(dataOf($.reads.keys), $.model) ?? [];
        return $.evolve({
          asking: false,
          busy: id,
          feedback: null,
          next: neighborOf(keys, id)?.id ?? null,
        }).run(writeOf(asked));
      },
      Created: ($) =>
        $.evolve({
          busy: null,
          dialog: (dialog) => ({ ...dialog, step: "key" as const }),
        }).run(HtmlCommand.focus(revealField, () => Message.Moved())),
      Rotated: ($, { made }) =>
        $.evolve({
          busy: null,
          dialog: { open: true, rotated: made.id, step: "key" },
          replaced: (before) => [...before, made],
        }),
      Revoked: ($, { id }) => {
        // The row takes the focused button with it: go to the row that takes
        // its place, or to Create when none is left.
        const { next } = $.model;
        return $.evolve({
          busy: null,
          feedback: "keyRevoked",
          revoked: (ids) => [...ids, id],
        }).run(
          HtmlCommand.focus(next ? revokeButton.at(next) : createButton, () =>
            Message.Moved()
          )
        );
      },
      RevokedAll: ($, { hasMore }) =>
        $.evolve({
          busy: null,
          feedback: hasMore ? "revokingRemaining" : "allRevoked",
        }),
      Failed: ($) => $.evolve({ busy: null, feedback: "updateFailed" }),
      Moved: ($) => $.model,
      Ticked: ($) => $.evolve({ live: true }),
    },
    view: (h, model) => {
      const { i18n } = h.reads;
      const t = i18n.t("settings.apiKeys");
      const keys = keysLeft(dataOf(h.reads.keys), model);
      const { asked, busy, feedback } = model;
      const small = (variant: "ghost" | "outline") =>
        plainButton(h).class(
          buttonVariants({ size: "sm", variant }),
          "caption-button"
        );
      return settingsList(
        h,
        {
          id: "api-keys",
          title: i18n.t("settings.integrations")("apiTitle"),
          action: h.div.class("caption-actions").children(
            keys &&
              keys.length > 1 &&
              small("ghost")
                // Keyed, or it takes over Create's button, and its focus.
                .key("revoke-all")
                .disabled(busy !== null)
                .on("click", Message.ClickedAsk({ asked: Asked.RevokeAll() }))
                .children(
                  busy === "all" && spinner(h, i18n.t("ui")("loading")),
                  t("revokeAll")
                ),
            small("outline")
              .key("create")
              .ref(createButton)
              .disabled(keys === undefined || busy !== null)
              .on("click", Message.OpenedDialog())
              .children(t("createKey"))
          ),
        },
        feedback &&
          !model.dialog.open &&
          h.div.class("settings-note").children(feedbackNote(h, feedback, t)),
        !keys && listSkeleton(h, t("loading")),
        keys?.length === 0 && h.p.class("settings-note").children(t("empty")),
        keys &&
          keys.length > 0 &&
          h.ul
            .attr("aria-label", t("listLabel"))
            .class("settings-lines")
            .children(keys.map((key) => keyRow(h, key, model, i18n))),
        keyDialog(h, model, h.reads.reveal, i18n),
        asked &&
          Confirmation(h, {
            props: {
              ...confirmCopy(asked, t),
              cancelLabel: i18n.t("common")("cancel"),
              open: model.asking,
            },
            onEmit: {
              Cancel: () => Message.Cancelled(),
              Confirm: () => Message.Confirmed(),
              Closed: () => undefined,
            },
          })
      );
    },
    subscriptions: () => [clock(() => Message.Ticked())],
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        CreateKey.layer,
        RotateKey.layer,
        RevokeKey.layer,
        RevokeAllKeys.layer,
        CopyKey.layer,
        HideKey.layer
      ).pipe(Layer.provide(Secrets.layer))
    )
  );

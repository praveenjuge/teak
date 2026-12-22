import type { V1Result } from "@teak/api/operations";
import type { TeakTranslator } from "@teak/i18n";
import { API_KEY_NAME_MAX_LENGTH } from "@teak/shared/apiKeyName";
import { Context, Data, Effect, Layer, Redacted, Schema } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Copy, KeyRound as KeyIcon, RotateCw, Trash } from "vadivam";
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
import { dataRow, iconTile, settingsCard, spinner } from "./settingsView";

const API_DOCS_URL = "https://teakvault.com/docs/api";
const UNNAMED = ["", "API Keys", "Default API key"];

export const ApiKeys = shareQuery("ApiKeys", accountQueries.apiKeys());
type ApiKey = V1Result<"listApiKeys">["items"][number];

interface Reveal {
  readonly id: string;
  readonly secret: Redacted.Redacted<string>;
}

/**
 * New keys' secrets, shown once. They stay out of the Model: the server sends
 * a component's Model to the browser, and history keeps it.
 */
const revealsAtom = Atom.make<readonly Reveal[]>([]);
const Reveals = UiAtom.share(revealsAtom, { name: "RevealedApiKeys" });

const Feedback = Schema.Literals([
  "allRevoked",
  "copyFailed",
  "keyCopied",
  "keyCreated",
  "keyRegenerated",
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

const Message = UiSchema.TaggedEnum({
  UpdatedName: { value: Schema.String },
  SubmittedName: {},
  FocusedReveal: { id: Schema.String },
  ClickedCopy: { id: Schema.String },
  Copied: { feedback: Feedback },
  ClickedAsk: { asked: Asked },
  Cancelled: {},
  Confirmed: {},
  Created: {},
  Rotated: {},
  Revoked: { id: Schema.String },
  RevokedAll: { hasMore: Schema.Boolean },
  Failed: {},
  Moved: {},
  Ticked: {},
});

class NoSecret extends Data.TaggedError("NoSecret") {}

class Secrets extends Context.Service<Secrets>()("settings/ApiKeySecrets", {
  make: Effect.map(AtomRegistry.AtomRegistry, (registry) => ({
    copy: (id: string) =>
      Effect.gen(function* () {
        const shown = registry
          .get(revealsAtom)
          .find((reveal) => reveal.id === id);
        if (!shown) {
          return yield* new NoSecret();
        }
        yield* writeClipboardText(Redacted.value(shown.secret));
      }),
    hide: (gone: (id: string) => boolean) =>
      Effect.sync(() =>
        registry.update(revealsAtom, (shown) =>
          shown.filter(({ id }) => !gone(id))
        )
      ),
    /** Shows a new key's secret, in place of the key it replaces. */
    show: (made: { id: string; key: string }, replaced?: string) =>
      made.key
        ? Effect.sync(() =>
            registry.update(revealsAtom, (shown) => [
              { id: made.id, secret: Redacted.make(made.key) },
              ...shown.filter(({ id }) => id !== replaced),
            ])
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
          Effect.flatMap((made) => secrets.show(made)),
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
          Effect.flatMap((made) => secrets.show(made, id)),
          Effect.match({
            onSuccess: () => Message.Rotated(),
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
      const secrets = yield* Secrets;
      const send = yield* writer(v1Mutation("revokeApiKey"));
      return ({ id }) =>
        send({ params: { keyId: id } }).pipe(
          Effect.andThen(secrets.hide((key) => key === id)),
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
      const secrets = yield* Secrets;
      const send = yield* writer(v1Mutation("revokeAllApiKeys"));
      return () =>
        send({}).pipe(
          Effect.tap(() => secrets.hide(() => true)),
          Effect.match({
            onSuccess: ({ hasMore }) => Message.RevokedAll({ hasMore }),
            onFailure: failed,
          })
        );
    })
  );
}

class CopyKey extends Command.Service<CopyKey>()("settings/CopyKey", {
  args: { id: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Secrets,
      (secrets) =>
        ({ id }) =>
          secrets.copy(id).pipe(
            Effect.match({
              onSuccess: () => Message.Copied({ feedback: "keyCopied" }),
              onFailure: () => Message.Copied({ feedback: "copyFailed" }),
            })
          )
    )
  );
}

const createButton = Html.ref("CreateKey", "button");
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
  /** Revoked here, so gone at once, before the list is read again. */
  revoked: Schema.Array(Schema.String),
});
type Model = typeof Model.Type;
type H = Html.H<typeof Message.Type>;

const visibleName = (name: string) =>
  UNNAMED.includes(name.trim()) ? null : name.trim();

const keysLeft = (
  keys: readonly ApiKey[] | undefined,
  revoked: readonly string[]
) => keys?.filter(({ id }) => !revoked.includes(id));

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

const inputClass =
  "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 flex w-full min-w-0 rounded-full border px-3 py-1 text-base transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50";

function header(
  h: H,
  { busy, loading }: { busy: string | null; loading: boolean },
  { t: translations }: Translations
) {
  const t = translations("settings.integrations");
  const [before, link = "", after = ""] = t
    .markup("apiDescription", { link: (text) => `{link}${text}{link}` })
    .split("{link}");
  return dataRow(h, {
    icon: iconTile(h, KeyIcon, "bg-amber-500 text-white"),
    label: t("apiTitle"),
    labelId: "api-keys-title",
    description: h.span.children(
      before,
      h.a
        .attrs({ href: API_DOCS_URL, rel: "noopener", target: "_blank" })
        .class("text-primary font-medium hover:underline")
        .children(link),
      after
    ),
    action: h.button
      .ref(createButton)
      .attrs({ type: "button", "data-slot": "button" })
      .disabled(loading || busy !== null)
      .class(buttonVariants({ size: "sm" }))
      .on("click", Message.SubmittedName())
      .children(
        busy === "create" && spinner(h, translations("ui")("loading")),
        translations("settings.apiKeys")("createKey")
      ),
  });
}

function nameField(
  h: H,
  { name, disabled }: { name: string; disabled: boolean },
  t: TeakTranslator<"settings.apiKeys">
) {
  return h.div.class("flex flex-col gap-1.5 px-4 py-3").children(
    h.label
      .attrs({ for: "api-key-name", "data-slot": "label" })
      .class("flex items-center gap-2 text-xs font-normal select-none")
      .children(t("nameLabel")),
    h.input
      .attrs({
        id: "api-key-name",
        "data-slot": "input",
        maxlength: String(API_KEY_NAME_MAX_LENGTH),
        placeholder: t("namePlaceholder"),
      })
      .class(inputClass, "h-8 bg-transparent sm:max-w-xs md:text-sm")
      .disabled(disabled)
      .value(name)
      .on("input", ({ value }) => Message.UpdatedName({ value }))
      .on(
        "keydown",
        ({ key, composing }) =>
          key === "Enter" && !composing ? Message.SubmittedName() : undefined,
        { preventDefault: true }
      )
  );
}

function revealed(
  h: H,
  { id, secret }: Reveal,
  { t: translations }: Translations
) {
  const t = translations("settings.apiKeys");
  return h.div
    .key(id)
    .class("bg-muted/40 space-y-2.5 px-4 py-3")
    .children(
      h.p.class("text-sm font-medium").children(t("copyNewKey")),
      h.div.class("flex gap-2").children(
        h.input
          .ref(revealField.at(id))
          .attrs({
            "aria-label": t("newKeyLabel"),
            "data-slot": "input",
            readonly: "",
            autocomplete: "off",
          })
          .class(inputClass, "bg-background h-9 font-mono md:text-xs")
          .value(Redacted.value(secret))
          .on("focus", Message.FocusedReveal({ id })),
        h.button
          .attrs({ type: "button", "data-slot": "button" })
          .class(buttonVariants({ variant: "outline" }))
          .on("click", Message.ClickedCopy({ id }))
          .children(Icon(h, Copy), translations("common")("copy"))
      )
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
    .class("min-w-0 flex-1")
    .children(
      name && h.p.class("truncate text-sm font-medium").children(name),
      h.p
        .class(
          name
            ? "text-muted-foreground truncate font-mono text-xs leading-5"
            : "truncate font-mono text-[13px] leading-5"
        )
        .children(maskedKey),
      h.p
        .class("text-muted-foreground text-xs leading-5")
        .children(date ? t("created", { date }) : "\u00a0")
    );
  return h.li
    .key(id)
    .class("flex items-center gap-3 px-4 py-2.5")
    .children(
      iconTile(h, KeyIcon, "bg-muted text-muted-foreground"),
      summary,
      h.div.class("text-muted-foreground flex shrink-0 items-center").children(
        (status === "active" || status === "disabled") &&
          action(t("regenerateLabel", { identity }), t("regenerateKey"))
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

function keyList(
  h: H,
  keys: readonly ApiKey[],
  model: Model,
  i18n: Translations
) {
  const t = i18n.t("settings.apiKeys");
  return h.div.class("divide-y").children(
    h.ul
      .attr("aria-label", t("listLabel"))
      .class("divide-y")
      .children(keys.map((key) => keyRow(h, key, model, i18n))),
    h.div.class("flex justify-end px-2 py-1.5").children(
      h.button
        .attrs({ type: "button", "data-slot": "button" })
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-destructive hover:bg-destructive/10 hover:text-destructive"
        )
        .disabled(model.busy !== null)
        .on("click", Message.ClickedAsk({ asked: Asked.RevokeAll() }))
        .children(
          model.busy === "all" && spinner(h, i18n.t("ui")("loading")),
          t("revokeAll")
        )
    )
  );
}

function skeleton(h: H, label: string) {
  const bar = (width: string) =>
    h.span.class("bg-muted block h-3 animate-pulse rounded-full", width);
  const row = () =>
    h.div
      .class("flex items-center gap-3 px-4 py-3")
      .children(
        h.span.class("bg-muted size-7 shrink-0 animate-pulse rounded-lg"),
        h.span.class("flex-1 space-y-2").children(bar("w-2/5"), bar("w-1/4"))
      );
  return h.div
    .attrs({ "aria-busy": "true", role: "status" })
    .children(
      h.span.class("sr-only").children(label),
      h.div.attr("aria-hidden", "true").class("divide-y").children(row(), row())
    );
}

/** API keys: make one, see its secret once, regenerate or revoke it. */
export const ApiKeysSection = Html.component({
  name: "ApiKeys",
  model: Model,
  message: Message,
  reads: { i18n: I18n, keys: ApiKeys, reveals: Reveals },
})
  .make({
    init: () => ({
      busy: null,
      asked: null,
      asking: false,
      feedback: null,
      live: false,
      name: "",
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
      FocusedReveal: ($, { id }) =>
        $.run(HtmlCommand.select(revealField.at(id), () => Message.Moved())),
      ClickedCopy: ($, { id }) => $.run(CopyKey.make({ id })),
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
        return $.evolve({ asking: false, busy: id, feedback: null }).run(
          writeOf(asked)
        );
      },
      Created: ($) =>
        $.evolve({ busy: null, feedback: "keyCreated", name: "" }),
      Rotated: ($) => $.evolve({ busy: null, feedback: "keyRegenerated" }),
      Revoked: ($, { id }) => {
        // The row takes the focused button with it: go to the row that takes
        // its place, or to Create when none is left.
        const before = keysLeft(dataOf($.reads.keys), $.model.revoked) ?? [];
        const at = before.findIndex((key) => key.id === id);
        const left = before.filter((key) => key.id !== id);
        const next = left[Math.min(Math.max(at, 0), left.length - 1)];
        return $.evolve({
          busy: null,
          feedback: "keyRevoked",
          revoked: (ids) => [...ids, id],
        }).run(
          HtmlCommand.focus(
            next ? revokeButton.at(next.id) : createButton,
            () => Message.Moved()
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
      const keys = keysLeft(dataOf(h.reads.keys), model.revoked);
      const { asked, busy, feedback } = model;
      const failure = feedback !== null && FAILURES.includes(feedback);
      const loading = keys === undefined;
      return settingsCard(
        h,
        "api-keys",
        header(h, { busy, loading }, i18n),
        nameField(
          h,
          { name: model.name, disabled: loading || busy !== null },
          t
        ),
        feedback &&
          h.p
            .attr("role", failure ? "alert" : "status")
            .class(
              "px-4 py-2.5 text-xs leading-5",
              failure ? "text-destructive" : "text-muted-foreground"
            )
            .children(t(feedback)),
        h.reads.reveals.map((reveal) => revealed(h, reveal, i18n)),
        loading && skeleton(h, t("loading")),
        keys?.length === 0 &&
          h.p
            .class("text-muted-foreground px-4 py-3 text-[13px] leading-5")
            .children(t("empty")),
        keys && keys.length > 0 && keyList(h, keys, model, i18n),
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
        CopyKey.layer
      ).pipe(Layer.provide(Secrets.layer))
    )
  );

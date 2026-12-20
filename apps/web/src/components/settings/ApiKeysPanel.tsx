import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { API_KEY_NAME_MAX_LENGTH } from "@teak/shared/apiKeyName";
import { Data, Effect, Redacted, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { useRef, useState } from "react";
import {
  Copy,
  KeyRound as KeyIcon,
  LoaderCircle,
  RotateCw,
  Trash,
} from "vadivam";
import { writeClipboardText } from "@/lib/clipboard";
import { fire, useScoped } from "@/lib/scoped";
import { useLocalDateFormat } from "../../hooks/useLocalDateFormat";
import { buttonVariants } from "../ui/buttonVariants";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";

const API_DOCS_URL = "https://teakvault.com/docs/api";
const CREATED_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

export interface ApiKeyListItem {
  createdAt: number;
  id: string;
  lastUsedAt?: number | null;
  maskedKey: string;
  name: string;
  status: "active" | "disabled" | "rotating" | "expired" | "exhausted";
}

export interface CreatedApiKey {
  id?: string;
  key: string;
}

type PendingConfirm =
  | { kind: "revoke" | "rotate"; item: ApiKeyListItem }
  | { kind: "revokeAll" };

type ApiKeysTranslator = TeakTranslator<"settings.apiKeys">;

export function apiKeyConfirmCopy(
  pending: PendingConfirm,
  t: ApiKeysTranslator
) {
  if (pending.kind === "revokeAll") {
    return {
      title: t("revokeAllTitle"),
      description: t("revokeAllDescription"),
      confirmLabel: t("revokeAllConfirm"),
    };
  }
  const key = visibleKeyName(pending.item.name) ?? pending.item.maskedKey;
  return pending.kind === "revoke"
    ? {
        title: t("revokeTitle"),
        description: t("revokeDescription", { key }),
        confirmLabel: t("revokeConfirm"),
      }
    : {
        title: t("regenerateTitle"),
        description: t("regenerateDescription", { key }),
        confirmLabel: t("regenerateConfirm"),
      };
}

export function nextRevealedKeys(
  revealed: CreatedApiKey[],
  action:
    | { kind: "created"; key: CreatedApiKey }
    | { kind: "rotated"; keyId: string; key: CreatedApiKey }
    | { kind: "revoked"; keyId: string }
    | { kind: "revokedAll" }
): CreatedApiKey[] {
  switch (action.kind) {
    case "created":
      return [action.key, ...revealed];
    case "rotated":
      return [action.key, ...revealed.filter((key) => key.id !== action.keyId)];
    case "revoked":
      return revealed.filter((key) => key.id !== action.keyId);
    default:
      return [];
  }
}

export function focusIndexAfterRemoval(
  removedIndex: number,
  remaining: number
): number | null {
  if (remaining === 0) {
    return null;
  }
  return Math.min(removedIndex, remaining - 1);
}

class NoKeyReturned extends Data.TaggedError("NoKeyReturned") {}

interface ApiKeysPanelProps {
  isLoading: boolean;
  keys: ApiKeyListItem[] | undefined;
  onCreateKey: (name?: string) => Effect.Effect<CreatedApiKey | null, unknown>;
  onRevokeAllKeys?: () => Effect.Effect<
    { hasMore: boolean; revokedCount: number },
    unknown
  >;
  onRevokeKey: (keyId: string) => Effect.Effect<void, unknown>;
  onRotateKey: (keyId: string) => Effect.Effect<CreatedApiKey | null, unknown>;
}

const visibleKeyName = (name: string) => {
  const trimmed = name.trim();
  return ["", "API Keys", "Default API key"].includes(trimmed) ? null : trimmed;
};

const KeyAction = Schema.Union([
  Schema.TaggedStruct("Create", {}),
  Schema.TaggedStruct("Name", { value: Schema.String }),
  Schema.TaggedStruct("Copy", { index: Schema.Number }),
  Schema.TaggedStruct("Select", { index: Schema.Number }),
  Schema.TaggedStruct("RevokeAll", {}),
  Schema.TaggedStruct("Revoke", { id: Schema.String }),
  Schema.TaggedStruct("Rotate", { id: Schema.String }),
]);
const KeyRow = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  maskedKey: Schema.String,
  created: Schema.String,
  rotateLabel: Schema.NullOr(Schema.String),
  revokeLabel: Schema.String,
});
const iconButton = buttonVariants({ size: "icon", variant: "ghost" });
const KeyProps = Schema.Struct({
  title: Schema.String,
  before: Schema.String,
  link: Schema.String,
  after: Schema.String,
  nameLabel: Schema.String,
  placeholder: Schema.String,
  name: Schema.String,
  create: Schema.String,
  feedback: Schema.NullOr(
    Schema.Struct({ message: Schema.String, error: Schema.Boolean })
  ),
  // These are only populated by a client mutation and must never serialize.
  reveals: Schema.Array(
    Schema.Redacted(Schema.String, { disallowJsonEncode: true })
  ),
  copyNewKey: Schema.String,
  newKeyLabel: Schema.String,
  copy: Schema.String,
  pending: Schema.Boolean,
  loadingKeys: Schema.String,
  empty: Schema.NullOr(Schema.String),
  rows: Schema.Array(KeyRow),
  listLabel: Schema.String,
  rotateTitle: Schema.String,
  revokeTitle: Schema.String,
  busy: Schema.NullOr(Schema.String),
  loading: Schema.String,
  revokeAll: Schema.NullOr(Schema.String),
});
type H = Html.H<typeof KeyAction.Type>;
type Props = typeof KeyProps.Type;

function spinner(h: H, loading: string) {
  return h.span
    .attrs({ role: "status", "aria-label": loading })
    .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
}

function keyList(h: H, props: Props) {
  const {
    rows,
    busy,
    rotateTitle,
    revokeTitle,
    listLabel,
    loading,
    revokeAll,
  } = props;
  const row = ({
    id,
    name,
    maskedKey,
    created,
    rotateLabel,
    revokeLabel,
  }: typeof KeyRow.Type) => {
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
        h.p.class("text-muted-foreground text-xs leading-5").children(created)
      );
    const actions = h.div
      .class("text-muted-foreground flex shrink-0 items-center")
      .children(
        rotateLabel &&
          h.button
            .attrs({
              "aria-label": rotateLabel,
              title: rotateTitle,
              type: "button",
              "data-slot": "button",
            })
            .disabled(busy !== null)
            .class(iconButton)
            .on("click", { _tag: "Rotate", id })
            .children(busy === id ? spinner(h, loading) : Icon(h, RotateCw)),
        h.button
          .attrs({
            "aria-label": revokeLabel,
            title: revokeTitle,
            type: "button",
            "data-slot": "button",
            "data-api-key-revoke": "",
          })
          .disabled(busy !== null)
          .class(iconButton)
          .on("click", { _tag: "Revoke", id })
          .children(Icon(h, Trash))
      );
    return h.li
      .key(id)
      .class("flex items-center gap-3 px-4 py-2.5")
      .children(
        h.span
          .class(
            "flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
          )
          .children(Icon(h, KeyIcon, { class: "size-4" })),
        summary,
        actions
      );
  };
  return h.div.class("divide-y").children(
    h.ul
      .attr("aria-label", listLabel)
      .class("divide-y")
      .children(rows.map(row)),
    revokeAll &&
      h.div.class("flex justify-end px-2 py-1.5").children(
        h.button
          .attrs({ type: "button", "data-slot": "button" })
          .class(
            buttonVariants({ size: "sm", variant: "ghost" }),
            "text-destructive hover:bg-destructive/10 hover:text-destructive"
          )
          .disabled(busy !== null)
          .on("click", { _tag: "RevokeAll" })
          .children(busy === "all" && spinner(h, loading), revokeAll)
      )
  );
}

const inputClass =
  "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 flex w-full min-w-0 rounded-full border px-3 py-1 text-base transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50";
const disabled = (p: Props) => p.pending || p.busy !== null;

function header(h: H, p: Props) {
  const tile = h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500 text-white"
    )
    .children(Icon(h, KeyIcon, { class: "size-4" }));
  const link = h.a
    .attrs({ href: API_DOCS_URL, rel: "noopener", target: "_blank" })
    .class("text-primary font-medium hover:underline")
    .children(p.link);
  const label = h.div
    .class("min-w-0 flex-1")
    .children(
      h.h3
        .attr("id", "api-keys-title")
        .class("text-sm leading-5 font-normal")
        .children(p.title),
      h.div
        .class("text-muted-foreground text-[13px] leading-5")
        .children(p.before, link, p.after)
    );
  const create = h.button
    .attrs({ type: "button", "data-slot": "button", "data-api-key-create": "" })
    .disabled(disabled(p))
    .class(buttonVariants({ size: "sm" }))
    .on("click", { _tag: "Create" })
    .children(p.busy === "create" && spinner(h, p.loading), p.create);
  return h.div
    .attr("data-slot", "settings-row")
    .class(
      "flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 basis-24 items-center gap-3")
        .children(tile, label),
      create
    );
}

function nameField(h: H, p: Props) {
  return h.div.class("flex flex-col gap-1.5 px-4 py-3").children(
    h.label
      .attrs({ for: "api-key-name", "data-slot": "label" })
      .class("flex items-center gap-2 text-xs font-normal select-none")
      .children(p.nameLabel),
    h.input
      .attrs({
        id: "api-key-name",
        "data-slot": "input",
        maxlength: String(API_KEY_NAME_MAX_LENGTH),
        placeholder: p.placeholder,
      })
      .class(inputClass, "h-8 bg-transparent sm:max-w-xs md:text-sm")
      .disabled(disabled(p))
      .value(p.name)
      .on("input", ({ value }) => ({ _tag: "Name", value }))
      .on(
        "keydown",
        ({ key, composing }) =>
          key === "Enter" && !composing ? { _tag: "Create" } : undefined,
        { preventDefault: true }
      )
  );
}

function reveal(h: H, p: Props, index: number) {
  const field = h.input
    .attrs({
      "aria-label": p.newKeyLabel,
      "data-slot": "input",
      "data-key-reveal": "",
      readonly: "",
      autocomplete: "off",
    })
    .class(inputClass, "bg-background h-9 font-mono md:text-xs")
    .value(Redacted.value(p.reveals[index]))
    .on("focus", { _tag: "Select", index });
  const copy = h.button
    .attrs({ type: "button", "data-slot": "button" })
    .class(buttonVariants({ variant: "outline" }))
    .on("click", { _tag: "Copy", index })
    .children(Icon(h, Copy), p.copy);
  return h.div
    .class("bg-muted/40 space-y-2.5 px-4 py-3")
    .children(
      h.p.class("text-sm font-medium").children(p.copyNewKey),
      h.div.class("flex gap-2").children(field, copy)
    );
}

function skeleton(h: H, p: Props) {
  const row = () =>
    h.div
      .class("flex items-center gap-3 px-4 py-3")
      .children(
        h.span.class("bg-muted size-7 shrink-0 animate-pulse rounded-lg"),
        h.span
          .class("flex-1 space-y-2")
          .children(
            h.span.class("bg-muted block h-3 w-2/5 animate-pulse rounded-full"),
            h.span.class("bg-muted block h-3 w-1/4 animate-pulse rounded-full")
          )
      );
  return h.div
    .attrs({ "aria-busy": "true", role: "status" })
    .children(
      h.span.class("sr-only").children(p.loadingKeys),
      h.div.attr("aria-hidden", "true").class("divide-y").children(row(), row())
    );
}
const KeyPanel = Html.component({
  name: "ApiKeysPanel",
  props: KeyProps,
  model: Schema.Struct({}),
  message: KeyAction,
  events: KeyAction,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const p = h.props;
    const feedback =
      p.feedback &&
      h.p
        .attr("role", p.feedback.error ? "alert" : "status")
        .class(
          "px-4 py-2.5 text-xs leading-5",
          p.feedback.error ? "text-destructive" : "text-muted-foreground"
        )
        .children(p.feedback.message);
    const body = h.div.class("divide-y").children(
      nameField(h, p),
      feedback,
      p.reveals.map((_, index) => reveal(h, p, index)),
      p.pending && skeleton(h, p),
      p.empty &&
        h.p
          .class("text-muted-foreground px-4 py-3 text-[13px] leading-5")
          .children(p.empty),
      p.rows.length > 0 && keyList(h, p)
    );
    return h.section
      .attrs({
        id: "api-keys",
        "aria-labelledby": "api-keys-title",
        "data-slot": "settings-section",
      })
      .class("scroll-mt-20")
      .children(
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(header(h, p), body)
      );
  },
});

export function ApiKeysPanel({
  isLoading,
  keys,
  onCreateKey,
  onRevokeAllKeys,
  onRevokeKey,
  onRotateKey,
}: ApiKeysPanelProps) {
  const t = useTranslations("settings.apiKeys");
  const formatDate = useLocalDateFormat(CREATED_FORMAT);
  const ui = useTranslations("ui");
  const rows = keys?.map((item) => {
    const createdAt = formatDate?.(item.createdAt);
    const name = visibleKeyName(item.name);
    const identity = [
      name,
      item.maskedKey,
      createdAt && t("identityCreated", { date: createdAt }),
    ]
      .filter(Boolean)
      .join(", ");
    const canRotate = item.status === "active" || item.status === "disabled";
    return {
      id: item.id,
      name,
      maskedKey: item.maskedKey,
      created: createdAt ? t("created", { date: createdAt }) : " ",
      rotateLabel: canRotate ? t("regenerateLabel", { identity }) : null,
      revokeLabel: t("revokeLabel", { identity }),
    };
  });
  const tIntegrations = useTranslations("settings.integrations");
  const [revealedKeys, setRevealedKeys] = useState<CreatedApiKey[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(
    null
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    message: string;
    error: boolean;
  } | null>(null);
  const actionInFlight = useRef<boolean>(false);
  const [newKeyName, setNewKeyName] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const tc = useTranslations("common");
  const revealFields = () =>
    listRef.current?.querySelectorAll<HTMLInputElement>("[data-key-reveal]");
  // The revoked key's row and its Revoke button leave the list, which would
  // drop focus to the page; this says where it was.
  const revokedFocus = useRef<{ id: string; index: number } | null>(null);

  useScoped(
    () =>
      Effect.sync(() => {
        const pending = revokedFocus.current;
        if (!(pending && keys) || busy !== null) {
          return;
        }
        if (keys.some((key) => key.id === pending.id)) {
          return;
        }
        revokedFocus.current = null;
        const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>(
          "[data-api-key-revoke]"
        );
        const index = focusIndexAfterRemoval(
          pending.index,
          buttons?.length ?? 0
        );
        (index === null
          ? listRef.current?.querySelector<HTMLButtonElement>(
              "[data-api-key-create]"
            )
          : buttons?.[index]
        )?.focus();
      }),
    [keys, busy]
  );

  const perform = (id: string, action: Effect.Effect<string, unknown>) => {
    if (actionInFlight.current) {
      return;
    }
    actionInFlight.current = true;
    setBusy(id);
    setFeedback(null);
    fire(
      action.pipe(
        Effect.match({
          onFailure: () =>
            setFeedback({
              message: t("updateFailed"),
              error: true,
            }),
          onSuccess: (message) => setFeedback({ message, error: false }),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            actionInFlight.current = false;
            setBusy(null);
          })
        )
      )
    );
  };

  const create = () =>
    perform(
      "create",
      Effect.suspend(() => onCreateKey(newKeyName.trim() || undefined)).pipe(
        Effect.flatMap((key) =>
          key ? Effect.succeed(key) : Effect.fail(new NoKeyReturned())
        ),
        Effect.map((key) => {
          setNewKeyName("");
          setRevealedKeys((current) =>
            nextRevealedKeys(current, { kind: "created", key })
          );
          return t("keyCreated");
        })
      )
    );
  const revokeAll = () =>
    perform(
      "all",
      onRevokeAllKeys === undefined
        ? Effect.succeed("")
        : Effect.map(Effect.suspend(onRevokeAllKeys), (result) => {
            setRevealedKeys((current) =>
              nextRevealedKeys(current, { kind: "revokedAll" })
            );
            return result.hasMore ? t("revokingRemaining") : t("allRevoked");
          })
    );
  const revoke = (item: ApiKeyListItem) =>
    perform(
      item.id,
      Effect.suspend(() => {
        revokedFocus.current = {
          id: item.id,
          index: keys?.findIndex((key) => key.id === item.id) ?? 0,
        };
        return onRevokeKey(item.id);
      }).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            revokedFocus.current = null;
          })
        ),
        Effect.map(() => {
          setRevealedKeys((current) =>
            nextRevealedKeys(current, { kind: "revoked", keyId: item.id })
          );
          return t("keyRevoked");
        })
      )
    );
  const rotate = (item: ApiKeyListItem) =>
    perform(
      item.id,
      Effect.suspend(() => onRotateKey(item.id)).pipe(
        Effect.flatMap((key) =>
          key ? Effect.succeed(key) : Effect.fail(new NoKeyReturned())
        ),
        Effect.map((key) => {
          setRevealedKeys((current) =>
            nextRevealedKeys(current, { kind: "rotated", keyId: item.id, key })
          );
          return t("keyRegenerated");
        })
      )
    );
  const confirm = (pending: PendingConfirm) => {
    setPendingConfirm(pending);
    setConfirmOpen(true);
  };
  const runConfirmed = () => {
    if (!pendingConfirm) {
      return;
    }
    if (pendingConfirm.kind === "revokeAll") {
      revokeAll();
    } else if (pendingConfirm.kind === "revoke") {
      revoke(pendingConfirm.item);
    } else {
      rotate(pendingConfirm.item);
    }
  };
  const copy = (revealedKey: CreatedApiKey) =>
    fire(
      writeClipboardText(revealedKey.key).pipe(
        Effect.match({
          onFailure: () =>
            setFeedback({
              message: t("copyFailed"),
              error: true,
            }),
          onSuccess: () =>
            setFeedback({ message: t("keyCopied"), error: false }),
        })
      )
    );

  const [before, link = "", after = ""] = tIntegrations
    .markup("apiDescription", { link: (text) => `{link}${text}{link}` })
    .split("{link}");
  function onEmit(action: typeof KeyAction.Type) {
    switch (action._tag) {
      case "Create":
        if (!isLoading && busy === null) {
          create();
        }
        break;
      case "Name":
        setNewKeyName(action.value);
        break;
      case "Select":
        revealFields()?.[action.index]?.select();
        break;
      case "Copy": {
        const item = revealedKeys[action.index];
        if (item) {
          copy(item);
        }
        break;
      }
      case "RevokeAll":
        confirm({ kind: "revokeAll" });
        break;
      case "Rotate":
      case "Revoke": {
        const item = keys?.find((key) => key.id === action.id);
        if (item) {
          confirm({
            kind: action._tag === "Rotate" ? "rotate" : "revoke",
            item,
          });
        }
        break;
      }
      default:
        break;
    }
  }
  return (
    <div className="contents" ref={listRef}>
      <EffectView
        component={KeyPanel}
        onEmit={onEmit}
        props={{
          title: tIntegrations("apiTitle"),
          before,
          link,
          after,
          nameLabel: t("nameLabel"),
          placeholder: t("namePlaceholder"),
          name: newKeyName,
          create: t("createKey"),
          feedback,
          reveals: revealedKeys.map(({ key }) => Redacted.make(key)),
          copyNewKey: t("copyNewKey"),
          newKeyLabel: t("newKeyLabel"),
          copy: tc("copy"),
          pending: isLoading,
          loadingKeys: t("loading"),
          empty: !isLoading && keys?.length === 0 ? t("empty") : null,
          rows: rows ?? [],
          busy,
          loading: ui("loading"),
          listLabel: t("listLabel"),
          rotateTitle: t("regenerateKey"),
          revokeTitle: t("revokeKey"),
          revokeAll: onRevokeAllKeys ? t("revokeAll") : null,
        }}
      />
      {pendingConfirm ? (
        <ConfirmDialog
          {...apiKeyConfirmCopy(pendingConfirm, t)}
          onConfirm={runConfirmed}
          onOpenChange={setConfirmOpen}
          open={confirmOpen}
        />
      ) : null}
    </div>
  );
}

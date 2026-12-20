import type { TeakTranslator } from "@teak/i18n";
import { useTranslations } from "@teak/i18n/react";
import { API_KEY_NAME_MAX_LENGTH } from "@teak/shared/apiKeyName";
import { Data, Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { useRef, useState } from "react";
import { KeyRound as KeyIcon, LoaderCircle, RotateCw, Trash } from "vadivam";
import { Copy, KeyRound } from "vadivam-react";
import { writeClipboardText } from "@/lib/clipboard";
import { fire, useScoped } from "@/lib/scoped";
import { useLocalDateFormat } from "../../hooks/useLocalDateFormat";
import { Button } from "../ui/button";
import { buttonVariants } from "../ui/buttonVariants";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { SettingsEmptyState, SettingsListSkeleton } from "./SettingsDialog";
import { SettingsSection, SettingsTile } from "./SettingsSection";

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
const KeyList = Html.component({
  name: "ApiKeyList",
  props: Schema.Struct({
    rows: Schema.Array(KeyRow),
    listLabel: Schema.String,
    rotateTitle: Schema.String,
    revokeTitle: Schema.String,
    busy: Schema.NullOr(Schema.String),
    loading: Schema.String,
    revokeAll: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({}),
  message: KeyAction,
  events: KeyAction,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const {
      rows,
      busy,
      rotateTitle,
      revokeTitle,
      listLabel,
      loading,
      revokeAll,
    } = h.props;
    const spinner = () =>
      h.span
        .attrs({ role: "status", "aria-label": loading })
        .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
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
              .children(busy === id ? spinner() : Icon(h, RotateCw)),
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
            .children(busy === "all" && spinner(), revokeAll)
        )
    );
  },
});

function RevealedKey({ value, onCopy }: { value: string; onCopy: () => void }) {
  const t = useTranslations("settings.apiKeys");
  const tc = useTranslations("common");
  return (
    <div className="bg-muted/40 space-y-2.5 px-4 py-3">
      <p className="text-sm font-medium">{t("copyNewKey")}</p>
      <div className="flex gap-2">
        <Input
          aria-label={t("newKeyLabel")}
          className="bg-background font-mono md:text-xs"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={value}
        />
        <Button onClick={onCopy} variant="outline">
          <Copy />
          {tc("copy")}
        </Button>
      </div>
    </div>
  );
}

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
  const createButtonRef = useRef<HTMLButtonElement>(null);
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
        (index === null ? createButtonRef.current : buttons?.[index])?.focus();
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

  return (
    <SettingsSection
      action={
        <Button
          className="shrink-0"
          disabled={isLoading || busy !== null}
          onClick={create}
          ref={createButtonRef}
          size="sm"
        >
          {busy === "create" ? <Spinner /> : null}
          {t("createKey")}
        </Button>
      }
      description={tIntegrations.rich("apiDescription", {
        link: (chunks) => (
          <a
            className="text-primary font-medium hover:underline"
            href={API_DOCS_URL}
            rel="noopener"
            target="_blank"
          >
            {chunks}
          </a>
        ),
      })}
      flush
      icon={<SettingsTile icon={KeyRound} tone="amber" />}
      id="api-keys"
      title={tIntegrations("apiTitle")}
    >
      <div className="divide-y" ref={listRef}>
        <div className="flex flex-col gap-1.5 px-4 py-3">
          <Label className="text-xs font-normal" htmlFor="api-key-name">
            {t("nameLabel")}
          </Label>
          <Input
            className="h-8 sm:max-w-xs"
            disabled={isLoading || busy !== null}
            id="api-key-name"
            maxLength={API_KEY_NAME_MAX_LENGTH}
            onChange={(event) => setNewKeyName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                create();
              }
            }}
            placeholder={t("namePlaceholder")}
            value={newKeyName}
          />
        </div>
        {feedback ? (
          <p
            className={
              feedback.error
                ? "text-destructive px-4 py-2.5 text-xs leading-5"
                : "text-muted-foreground px-4 py-2.5 text-xs leading-5"
            }
            role={feedback.error ? "alert" : "status"}
          >
            {feedback.message}
          </p>
        ) : null}
        {revealedKeys.map((revealedKey) => (
          <RevealedKey
            key={revealedKey.id ?? revealedKey.key}
            onCopy={() => copy(revealedKey)}
            value={revealedKey.key}
          />
        ))}
        {isLoading ? (
          <SettingsListSkeleton label={t("loading")} rows={2} />
        ) : null}
        {!isLoading && keys?.length === 0 ? (
          <SettingsEmptyState>{t("empty")}</SettingsEmptyState>
        ) : null}
        {rows?.length ? (
          <EffectView
            component={KeyList}
            onEmit={(action) => {
              if (action._tag === "RevokeAll") {
                confirm({ kind: "revokeAll" });
                return;
              }
              const item = keys?.find((key) => key.id === action.id);
              if (item) {
                confirm({
                  kind: action._tag === "Rotate" ? "rotate" : "revoke",
                  item,
                });
              }
            }}
            props={{
              rows,
              busy,
              loading: ui("loading"),
              listLabel: t("listLabel"),
              rotateTitle: t("regenerateKey"),
              revokeTitle: t("revokeKey"),
              revokeAll: onRevokeAllKeys ? t("revokeAll") : null,
            }}
          />
        ) : null}
        {pendingConfirm ? (
          <ConfirmDialog
            {...apiKeyConfirmCopy(pendingConfirm, t)}
            onConfirm={runConfirmed}
            onOpenChange={setConfirmOpen}
            open={confirmOpen}
          />
        ) : null}
      </div>
    </SettingsSection>
  );
}

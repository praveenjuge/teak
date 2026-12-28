import type { V1Result } from "@teak/api/operations";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect, Schema, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { getFaviconUrl } from "@/components/media/faviconUrl";
import {
  ArchivedCopy,
  ArchivedCopyView,
} from "@/components/open-link/ArchivedCopyView";
import {
  CheckingLink,
  UnavailableCard,
} from "@/components/open-link/OpenLinkViews";
import { TabTitle } from "@/components/TabTitle";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom, writer } from "@/lib/appStore/ui";
import { I18n } from "@/lib/i18n";
import { pageTitle } from "@/lib/pageTitle";
import { cardQueries } from "@/lib/queries/cards";

export const OPEN_LINK_FADE_IN_MS = 120;
export const OPEN_LINK_SLOW_MS = 1500;
export const OPEN_LINK_LIMIT_MS = 4000;

type LinkOpenTarget = V1Result<"checkCardLink">;

interface SavedLink {
  readonly host: string | undefined;
  /** There is no such card, or it has no address that's safe to open. */
  readonly missing: boolean;
  readonly original: string | null;
}

/** What the vault knows of the link, by its card's id. */
const Link = UiAtom.family(
  Atom.family((cardId: string) => {
    const cardAtom = queryAtom(cardQueries.byUrlId({ id: cardId }));
    return Atom.make((get): SavedLink => {
      const card = dataOf(get(cardAtom));
      const original = sanitizeExternalUrl(card?.url) ?? null;
      return {
        host: urlHostForDisplay(card?.url),
        missing: card !== undefined && original === null,
        original,
      };
    });
  }),
  { name: "OpenedLink" }
);

const reportCheck = (target: LinkOpenTarget) => {
  if (target.target === "unavailable" || !target.outcome) {
    return;
  }
  captureEvent("dead_link_checked", {
    outcome: target.outcome,
    ...(target.reason ? { reason: target.reason } : {}),
  });
  if (target.target === "archive") {
    captureEvent("archived_copy_opened", { surface: "open_page" });
  }
};

const Target = Schema.declare(
  (value: unknown): value is LinkOpenTarget =>
    typeof value === "object" && value !== null && "target" in value
);

const Message = UiSchema.TaggedEnum({
  Answered: { target: Target },
  CardChanged: {},
  /** No answer worth waiting for, so the original opens. */
  GaveUp: {},
  OpenedOriginal: {},
  Shown: {},
  Slow: {},
});

class CheckLink extends Command.Service<CheckLink>()("open-link/Check", {
  args: { cardId: Schema.String },
  success: Schema.Union([Message.cases.Answered, Message.cases.GaveUp]),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      writer(v1Mutation("checkCardLink", { ordered: false })),
      (send) =>
        ({ cardId }) =>
          send({ params: { cardId } }).pipe(
            Effect.match({
              // A check that fails is never shown as dead: open the original.
              onFailure: () => Message.GaveUp(),
              onSuccess: (target) => Message.Answered({ target }),
            })
          )
    )
  );
}

const Report = Command.make(
  "ReportLinkCheck",
  { args: { target: Target } },
  ({ target }) =>
    Effect.sync(() => {
      reportCheck(target);
      return Component.noop;
    })
);

const LeaveFor = Command.make(
  "LeaveForLink",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      window.location.replace(url);
      return Component.noop;
    })
);

const waiting = Subscription.make(
  "OpenLinkWaits",
  Stream.mergeAll(
    [
      [OPEN_LINK_FADE_IN_MS, Message.Shown()] as const,
      [OPEN_LINK_SLOW_MS, Message.Slow()] as const,
      [OPEN_LINK_LIMIT_MS, Message.GaveUp()] as const,
    ].map(([millis, message]) =>
      Stream.fromEffect(Effect.as(Effect.sleep(millis), message))
    ),
    { concurrency: "unbounded" }
  )
);

const Model = Schema.Struct({
  copy: Schema.NullOr(ArchivedCopy),
  gaveUp: Schema.Boolean,
  phase: Schema.Literals(["checking", "leaving", "unavailable", "archive"]),
  slow: Schema.Boolean,
  visible: Schema.Boolean,
});

/**
 * Opens a link card's page: the original while it's alive, or Teak's own
 * copy of a page that is gone. A slow check gives way to the original.
 */
export const OpenLinkScreen = Html.component({
  name: "OpenLinkScreen",
  props: Schema.Struct({ cardId: Schema.String }),
  model: Model,
  message: Message,
  reads: {
    i18n: I18n,
    link: {
      onChange: () => Message.CardChanged(),
      provider: Link,
      select: (_model, { cardId }) => cardId,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        copy: null,
        gaveUp: false,
        phase: "checking",
        slow: false,
        visible: false,
      }).run(CheckLink.make($.props)),
    update: ($, message) => {
      const { missing, original } = $.reads.link;
      // Leaves once, however many answers arrive.
      const leaveFor = (url: string) =>
        $.evolve({ phase: "leaving" }).run(LeaveFor.make({ url }));
      const settle = () => {
        if (original) {
          return leaveFor(original);
        }
        return $.evolve({
          gaveUp: true,
          phase: missing ? "unavailable" : "checking",
        });
      };
      if ($.model.phase !== "checking") {
        return $.model;
      }
      switch (message._tag) {
        case "Shown":
          return $.evolve({ visible: true });
        case "Slow":
          return $.evolve({ slow: true });
        case "GaveUp":
          return settle();
        case "CardChanged":
          return $.model.gaveUp ? settle() : $.model;
        case "OpenedOriginal":
          return original ? leaveFor(original) : $.model;
        default: {
          const { target } = message;
          const report = Report.make({ target });
          const url =
            target.target === "unavailable"
              ? null
              : (sanitizeExternalUrl(target.url) ?? original);
          if (target.target === "unavailable" || url === null) {
            return $.evolve({ phase: "unavailable" });
          }
          if (target.target === "original") {
            return leaveFor(url).run(report);
          }
          return $.evolve({
            copy: {
              archiveUrl: target.archiveUrl,
              capturedAt: target.capturedAt,
              cardId: $.props.cardId,
              host: target.sourceHost ?? urlHostForDisplay(url) ?? url,
              url,
            },
            phase: "archive",
          }).run(report);
        }
      }
    },
    subscriptions: ({ model: { phase } }) =>
      phase === "checking" ? [waiting] : [],
    view: (h, { copy, phase, slow, visible }) => {
      const { host, original } = h.reads.link;
      const t = h.reads.i18n.t("screens.openLink");
      return h.div.class("contents").children(
        phase === "unavailable" &&
          UnavailableCard(h, { key: "unavailable", props: {} }),
        phase === "unavailable" &&
          TabTitle(h, {
            key: "unavailable-title",
            props: { title: pageTitle(t("unavailableTabTitle")) },
          }),
        copy &&
          TabTitle(h, {
            key: "copy-title",
            props: { title: `${t("archivedCopy")} · ${copy.host}` },
          }),
        copy && ArchivedCopyView(h, { key: "copy", props: copy }),
        (phase === "checking" || phase === "leaving") &&
          CheckingLink(h, {
            key: "checking",
            onEmit: { OpenOriginal: () => Message.OpenedOriginal() },
            props: {
              checking: host ? t("checking", { host }) : null,
              icon: getFaviconUrl(host) ?? null,
              openOriginal: t("openOriginalNow"),
              original: slow ? original : null,
              visible,
            },
          })
      );
    },
  })
  .pipe(Component.provide(CheckLink.layer));

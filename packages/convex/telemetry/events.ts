import { v } from "convex/values";
import { internalAction } from "../_generated/server";
import {
  EMAIL_ATTACHMENT_SKIP_REASONS,
  EMAIL_RECEIVED_OUTCOMES,
  type EmailAttachmentSkipReason,
  type EmailReceivedOutcome,
  resolveSizeBucket,
  type ServerEventCatalog,
  type ServerEventName,
} from "../shared/analytics";
import { captureBackendEvent } from "./posthog";

const INBOUND_EMAIL_EVENTS = [
  "email_received",
  "email_attachment_saved",
  "email_attachment_skipped",
  "email_save_toggled",
] as const satisfies readonly ServerEventName[];

export const emitInboundEmail = internalAction({
  args: {
    enabled: v.optional(v.boolean()),
    event: v.union(...INBOUND_EMAIL_EVENTS.map((event) => v.literal(event))),
    kind: v.optional(v.string()),
    outcome: v.optional(
      v.union(...EMAIL_RECEIVED_OUTCOMES.map((outcome) => v.literal(outcome)))
    ),
    reason: v.optional(
      v.union(
        ...EMAIL_ATTACHMENT_SKIP_REASONS.map((reason) => v.literal(reason))
      )
    ),
    sizeBytes: v.optional(v.number()),
    userId: v.string(),
  },
  returns: v.null(),
  handler: async (_ctx, args) => {
    await recordInboundEmailEvent(args, (event, properties) =>
      captureBackendEvent(event, args.userId, properties)
    );
    return null;
  },
});

export interface InboundEmailEventArgs {
  enabled?: boolean;
  event: (typeof INBOUND_EMAIL_EVENTS)[number];
  kind?: string;
  outcome?: EmailReceivedOutcome;
  reason?: EmailAttachmentSkipReason;
  sizeBytes?: number;
  userId: string;
}

export const recordInboundEmailEvent = async (
  args: InboundEmailEventArgs,
  record: <Name extends ServerEventName>(
    event: Name,
    properties: ServerEventCatalog[Name]
  ) => Promise<void>
): Promise<void> => {
  if (args.event === "email_received" && args.outcome) {
    await record(args.event, { outcome: args.outcome });
  } else if (args.event === "email_attachment_saved") {
    await record(args.event, {
      kind: args.kind ?? "other",
      size_bucket: resolveSizeBucket(args.sizeBytes ?? 0),
    });
  } else if (args.event === "email_attachment_skipped" && args.reason) {
    await record(args.event, { reason: args.reason });
  } else if (args.event === "email_save_toggled") {
    await record(args.event, { enabled: args.enabled === true });
  }
};

#!/usr/bin/env bun

/**
 * Applies Teak's R2 bucket configuration through the Cloudflare API:
 *
 * - lifecycle rules: export archives expire after 8 days (the Core Worker
 *   deletes them after 7; this is the backstop for anything it misses), and
 *   incomplete multipart uploads are aborted after a day;
 * - event notifications: every object written under `users/` or `dev/users/`
 *   goes to the bucket's R2 events queue, whose consumer deletes pending
 *   uploads nobody finalized (apps/core-worker/src/queues/r2Events.ts).
 *
 * Only lifecycle rules whose id, and notification rules whose description,
 * starts with R2_RULE_PREFIX are created, updated or deleted; every other
 * rule on the buckets is left as it is.
 *
 * Needs CLOUDFLARE_API_TOKEN with Workers R2 Storage: Edit and Queues: Read
 * on the account (Workers R2 Storage: Read is enough without --apply).
 *
 * Usage: bun run r2:lifecycle            # show what would change (no writes)
 *        bun run r2:lifecycle --check    # same, exit 1 when a bucket has drifted
 *        bun run r2:lifecycle --apply    # make the changes
 */

import { Console, Effect, Schema } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  AnyResult,
  CLOUDFLARE_ACCOUNT_ID,
  CloudflareApi,
  CloudflareCallFailed,
} from "./cloudflare-client.ts";

export const R2_RULE_PREFIX = "teak-";
const DAY_SECONDS = 24 * 60 * 60;

interface AgeCondition {
  maxAge: number;
  type: "Age";
}

// A type, not an interface, so a desired rule fits where live rules go.
// biome-ignore lint/style/useConsistentTypeDefinitions: an interface has no implicit index signature, which live rules need.
export type LifecycleRule = {
  abortMultipartUploadsTransition?: { condition: AgeCondition };
  conditions: { prefix: string };
  deleteObjectsTransition?: { condition: AgeCondition };
  enabled: boolean;
  id: string;
  storageClassTransitions?: unknown[];
};

/**
 * A rule as the bucket has it. Every field is kept as Cloudflare sent it,
 * since the lifecycle API replaces all rules at once and rules this script
 * doesn't own go back unchanged.
 */
const LiveLifecycleRule = Schema.StructWithRest(
  Schema.Struct({
    abortMultipartUploadsTransition: Schema.optional(Schema.Unknown),
    conditions: Schema.optional(
      Schema.StructWithRest(
        Schema.Struct({ prefix: Schema.optional(Schema.String) }),
        [Schema.Record(Schema.String, Schema.Unknown)]
      )
    ),
    deleteObjectsTransition: Schema.optional(Schema.Unknown),
    enabled: Schema.Boolean,
    id: Schema.String,
    storageClassTransitions: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)]
);
export type LiveLifecycleRule = typeof LiveLifecycleRule.Type;

export interface NotificationRule {
  actions: string[];
  description: string;
  prefix: string;
  suffix: string;
}

const LiveNotificationRule = Schema.Struct({
  actions: Schema.optional(Schema.Array(Schema.String)),
  description: Schema.optional(Schema.String),
  prefix: Schema.optional(Schema.String),
  ruleId: Schema.String,
  suffix: Schema.optional(Schema.String),
});
export type LiveNotificationRule = typeof LiveNotificationRule.Type;

export interface BucketConfig {
  lifecycle: LifecycleRule[];
  notifications: Record<string, NotificationRule[]>;
}

const OBJECT_CREATE = ["PutObject", "CompleteMultipartUpload", "CopyObject"];

const expire = (id: string, prefix: string, days: number): LifecycleRule => ({
  conditions: { prefix },
  deleteObjectsTransition: {
    condition: { maxAge: days * DAY_SECONDS, type: "Age" },
  },
  enabled: true,
  id,
});

const ABORT_INCOMPLETE_UPLOADS: LifecycleRule = {
  abortMultipartUploadsTransition: {
    condition: { maxAge: DAY_SECONDS, type: "Age" },
  },
  conditions: { prefix: "" },
  enabled: true,
  id: `${R2_RULE_PREFIX}abort-incomplete-uploads`,
};

const userWrites = (description: string, prefix: string): NotificationRule => ({
  actions: OBJECT_CREATE,
  description: `${R2_RULE_PREFIX}${description}`,
  prefix,
  suffix: "",
});

export const R2_BUCKETS = {
  // Production. The dev/ rules cover objects development wrote here before it
  // moved to its own bucket on 19 Oct 2026.
  "teak-files-prod": {
    lifecycle: [
      expire(`${R2_RULE_PREFIX}expire-exports`, "exports/", 8),
      expire(`${R2_RULE_PREFIX}expire-dev-exports`, "dev/exports/", 8),
      ABORT_INCOMPLETE_UPLOADS,
    ],
    notifications: {
      "teak-r2-events": [
        userWrites("user-writes", "users/"),
        userWrites("dev-user-writes", "dev/users/"),
      ],
    },
  },
} satisfies Record<string, BucketConfig>;

export interface ChangePlan<Desired, Live> {
  create: Desired[];
  remove: Live[];
  unchanged: Desired[];
  update: { live: Live; rule: Desired }[];
}

const emptyPlan = <D, L>(): ChangePlan<D, L> => ({
  create: [],
  remove: [],
  unchanged: [],
  update: [],
});

export const hasChanges = (plan: ChangePlan<unknown, unknown>): boolean =>
  plan.create.length + plan.update.length + plan.remove.length > 0;

const AgeTransition = Schema.Struct({
  condition: Schema.Struct({
    maxAge: Schema.Number,
    type: Schema.Literal("Age"),
  }),
});
const isAgeTransition = Schema.is(AgeTransition);

const ageOf = (transition: unknown) =>
  isAgeTransition(transition) ? transition.condition.maxAge : null;

const sameLifecycleRule = (live: LiveLifecycleRule, rule: LifecycleRule) =>
  live.enabled === rule.enabled &&
  (live.conditions?.prefix ?? "") === rule.conditions.prefix &&
  ageOf(live.deleteObjectsTransition) === ageOf(rule.deleteObjectsTransition) &&
  ageOf(live.abortMultipartUploadsTransition) ===
    ageOf(rule.abortMultipartUploadsTransition) &&
  (live.storageClassTransitions?.length ?? 0) === 0;

export const planLifecycle = (
  live: readonly LiveLifecycleRule[],
  desired: readonly LifecycleRule[]
): ChangePlan<LifecycleRule, LiveLifecycleRule> => {
  const owned = live.filter((rule) => rule.id.startsWith(R2_RULE_PREFIX));
  const plan = emptyPlan<LifecycleRule, LiveLifecycleRule>();
  for (const rule of desired) {
    const current = owned.find((candidate) => candidate.id === rule.id);
    if (!current) {
      plan.create.push(rule);
    } else if (sameLifecycleRule(current, rule)) {
      plan.unchanged.push(rule);
    } else {
      plan.update.push({ live: current, rule });
    }
  }
  plan.remove = owned.filter(
    (rule) => !desired.some((wanted) => wanted.id === rule.id)
  );
  return plan;
};

/**
 * The whole rule set to PUT: rules the script does not own, as they are,
 * then the desired ones. The lifecycle API replaces every rule at once.
 */
export const lifecycleRulesToPut = (
  live: readonly LiveLifecycleRule[],
  desired: readonly LifecycleRule[]
): (LiveLifecycleRule | LifecycleRule)[] => [
  ...live.filter((rule) => !rule.id.startsWith(R2_RULE_PREFIX)),
  ...desired,
];

const sameActions = (a: readonly string[] | undefined, b: readonly string[]) =>
  a !== undefined &&
  a.length === b.length &&
  b.every((action) => a.includes(action));

export const planNotifications = (
  live: readonly LiveNotificationRule[],
  desired: readonly NotificationRule[]
): ChangePlan<NotificationRule, LiveNotificationRule> => {
  const owned = live.filter((rule) =>
    rule.description?.startsWith(R2_RULE_PREFIX)
  );
  const plan = emptyPlan<NotificationRule, LiveNotificationRule>();
  for (const rule of desired) {
    const current = owned.find(
      (candidate) => candidate.description === rule.description
    );
    if (!current) {
      plan.create.push(rule);
    } else if (
      (current.prefix ?? "") === rule.prefix &&
      (current.suffix ?? "") === rule.suffix &&
      sameActions(current.actions, rule.actions)
    ) {
      plan.unchanged.push(rule);
    } else {
      plan.update.push({ live: current, rule });
    }
  }
  plan.remove = owned.filter(
    (rule) => !desired.some((wanted) => wanted.description === rule.description)
  );
  return plan;
};

const LifecycleConfig = Schema.Struct({
  rules: Schema.optional(Schema.Array(LiveLifecycleRule)),
});
const NotificationConfig = Schema.Struct({
  queues: Schema.optional(
    Schema.Array(
      Schema.Struct({
        queueName: Schema.String,
        rules: Schema.Array(LiveNotificationRule),
      })
    )
  ),
});
const Queues = Schema.Array(Schema.Struct({ queue_id: Schema.String }));

export interface BucketPlan {
  bucket: string;
  lifecycle: ChangePlan<LifecycleRule, LiveLifecycleRule>;
  notifications: Record<
    string,
    ChangePlan<NotificationRule, LiveNotificationRule>
  >;
}

export const bucketHasChanges = (plan: BucketPlan): boolean =>
  hasChanges(plan.lifecycle) ||
  Object.values(plan.notifications).some(hasChanges);

export const syncR2Buckets = Effect.fn("syncR2Buckets")(function* (options: {
  accountId?: string;
  apply: boolean;
  buckets?: Record<string, BucketConfig>;
}) {
  const accountId = options.accountId ?? CLOUDFLARE_ACCOUNT_ID;
  const log = Console.log;
  const { call } = yield* CloudflareApi;
  const plans: BucketPlan[] = [];

  for (const [bucket, config] of Object.entries(
    options.buckets ?? R2_BUCKETS
  )) {
    const lifecyclePath = `/accounts/${accountId}/r2/buckets/${bucket}/lifecycle`;
    const live =
      (yield* call("GET", lifecyclePath, { result: LifecycleConfig })).result
        ?.rules ?? [];
    const lifecycle = planLifecycle(live, config.lifecycle);

    const notificationPath = `/accounts/${accountId}/event_notifications/r2/${bucket}/configuration`;
    const liveNotifications =
      (yield* call("GET", notificationPath, {
        allowMissing: true,
        result: NotificationConfig,
      })).result?.queues ?? [];
    const notifications: BucketPlan["notifications"] = {};
    for (const [queueName, rules] of Object.entries(config.notifications)) {
      const liveRules =
        liveNotifications.find((queue) => queue.queueName === queueName)
          ?.rules ?? [];
      notifications[queueName] = planNotifications(liveRules, rules);
    }
    const plan: BucketPlan = { bucket, lifecycle, notifications };
    plans.push(plan);

    for (const rule of lifecycle.create) {
      yield* log(`${bucket}: create  lifecycle ${rule.id}`);
    }
    for (const { rule } of lifecycle.update) {
      yield* log(`${bucket}: update  lifecycle ${rule.id}`);
    }
    for (const rule of lifecycle.remove) {
      yield* log(`${bucket}: delete  lifecycle ${rule.id}`);
    }
    for (const rule of lifecycle.unchanged) {
      yield* log(`${bucket}: same    lifecycle ${rule.id}`);
    }
    for (const rule of live.filter(
      (candidate) => !candidate.id.startsWith(R2_RULE_PREFIX)
    )) {
      yield* log(`${bucket}: keep    lifecycle ${rule.id} (not managed here)`);
    }
    for (const [queueName, queuePlan] of Object.entries(notifications)) {
      for (const rule of queuePlan.create) {
        yield* log(
          `${bucket}: create  notification ${rule.description} → ${queueName}`
        );
      }
      for (const { rule } of queuePlan.update) {
        yield* log(
          `${bucket}: update  notification ${rule.description} → ${queueName}`
        );
      }
      for (const rule of queuePlan.remove) {
        yield* log(
          `${bucket}: delete  notification ${rule.description} → ${queueName}`
        );
      }
      for (const rule of queuePlan.unchanged) {
        yield* log(
          `${bucket}: same    notification ${rule.description} → ${queueName}`
        );
      }
    }

    if (!(options.apply && bucketHasChanges(plan))) {
      continue;
    }
    if (hasChanges(lifecycle)) {
      yield* call("PUT", lifecyclePath, {
        body: { rules: lifecycleRulesToPut(live, config.lifecycle) },
        result: AnyResult,
      });
    }
    for (const [queueName, queuePlan] of Object.entries(notifications)) {
      if (!hasChanges(queuePlan)) {
        continue;
      }
      const queues = yield* call(
        "GET",
        `/accounts/${accountId}/queues?name=${encodeURIComponent(queueName)}`,
        { result: Queues }
      );
      const queueId = queues.result?.[0]?.queue_id;
      if (!queueId) {
        return yield* new CloudflareCallFailed({
          message: `Queue ${queueName} does not exist; create it first`,
        });
      }
      const queuePath = `${notificationPath}/queues/${queueId}`;
      const stale = [
        ...queuePlan.remove,
        ...queuePlan.update.map(({ live: current }) => current),
      ].map((rule) => rule.ruleId);
      if (stale.length > 0) {
        yield* call("DELETE", queuePath, {
          body: { ruleIds: stale },
          result: AnyResult,
        });
      }
      const fresh = [
        ...queuePlan.create,
        ...queuePlan.update.map(({ rule }) => rule),
      ];
      if (fresh.length > 0) {
        yield* call("PUT", queuePath, {
          body: { rules: fresh },
          result: AnyResult,
        });
      }
    }
  }
  return plans;
});

const main = Effect.fn("r2Lifecycle")(function* (argv: string[]) {
  const args = new Set(argv);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    return yield* new ScriptFailure({
      code: 2,
      message:
        "CLOUDFLARE_API_TOKEN is not set (Workers R2 Storage: Edit and Queues: Read on the account).",
    });
  }
  const apply = args.has("--apply");
  const plans = yield* syncR2Buckets({ apply }).pipe(
    Effect.provide(CloudflareApi.layer(token)),
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  if (!apply && plans.some(bucketHasChanges)) {
    yield* Console.log("Dry run: re-run with --apply to make these changes.");
    if (args.has("--check")) {
      return 1;
    }
  }
  return 0;
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}

import { RATE_LIMIT_CONFIG } from "@teak/convex/shared/rateLimits";
import { and, asc, eq, isNull } from "drizzle-orm";
import { rateLimits } from "../vault/schema";
import type { WriteContext } from "./context";

// The write limits Convex's card functions spend (`rateLimiter.check` and
// `rateLimiter.limit` from @convex-dev/rate-limiter), as token buckets in the
// vault. The bucket math is the component's (`calculateRateLimit` and
// `_checkRateLimitInternal`): a bucket refills at `rate` per `period` up to
// `capacity`, and a reserving call may take it below zero by `maxReserved`.
// Convex shards a busy bucket so parallel writes rarely conflict; a vault
// runs one write at a time, so each bucket is one unsharded row.

type LimitName = keyof typeof RATE_LIMIT_CONFIG;

interface TokenBucket {
  capacity?: number;
  maxReserved?: number;
  period: number;
  rate: number;
}

interface LimitArgs {
  key?: string;
  reserve?: boolean;
}

export type LimitResult =
  | { ok: true; retryAfter?: number }
  | { ok: false; retryAfter: number };

interface BucketRow {
  _id: string;
  ts: number;
  value: number;
}

const bucketConfig = (name: LimitName): TokenBucket => {
  const config = RATE_LIMIT_CONFIG[name] as TokenBucket & { kind: string };
  if (config.kind !== "token bucket") {
    throw new Error(`${name} is not a token bucket`);
  }
  return config;
};

const bucketOf = (
  ctx: WriteContext,
  name: LimitName,
  key: string | undefined
): BucketRow | null =>
  ctx.docs.decode<BucketRow>(
    rateLimits,
    ctx.docs
      .select(rateLimits)
      .where(
        and(
          eq(rateLimits.name, name),
          key === undefined ? isNull(rateLimits.key) : eq(rateLimits.key, key)
        )
      )
      .orderBy(asc(rateLimits.creationTime))
      .limit(1)
      .values()
  )[0] ?? null;

const evaluate = (
  existing: BucketRow | null,
  config: TokenBucket,
  now: number,
  reserve: boolean
) => {
  const max = config.capacity ?? config.rate;
  const state = existing ?? { value: max, ts: now };
  const rate = config.rate / config.period;
  const value = Math.min(state.value + (now - state.ts) * rate, max) - 1;
  const retryAfter = value < 0 ? -value / rate : undefined;
  if (
    value < 0 &&
    (!reserve || (config.maxReserved && -value > config.maxReserved))
  ) {
    return {
      status: { ok: false, retryAfter: retryAfter as number } as LimitResult,
      value,
    };
  }
  return { status: { ok: true, retryAfter } as LimitResult, value };
};

/** `rateLimiter.check`: whether a token is there, spending nothing. */
export const checkLimit = (
  ctx: WriteContext,
  name: LimitName,
  { key, reserve = false }: LimitArgs = {}
): LimitResult =>
  evaluate(bucketOf(ctx, name, key), bucketConfig(name), ctx.now, reserve)
    .status;

/** `rateLimiter.limit` with `throws: false`: spends a token when one is there. */
export const spendLimit = (
  ctx: WriteContext,
  name: LimitName,
  { key, reserve = false }: LimitArgs = {}
): LimitResult => {
  const existing = bucketOf(ctx, name, key);
  const { status, value } = evaluate(
    existing,
    bucketConfig(name),
    ctx.now,
    reserve
  );
  if (status.ok) {
    if (existing) {
      ctx.docs.patch(rateLimits, existing._id, { ts: ctx.now, value });
    } else {
      ctx.docs.insert(rateLimits, { name, key, ts: ctx.now, value });
    }
  }
  return status;
};

import { RATE_LIMIT_CONFIG } from "@teak/shared/service/rateLimits";
import { Effect } from "effect";
import { rateLimits } from "../vault/schema";
import type { WriteContext } from "./context";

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
  { ok: true; retryAfter?: number } | { ok: false; retryAfter: number };

interface BucketRow {
  id: string;
  ts: number;
  value: number;
}

const bucketConfig = Effect.fnUntraced(function* (
  name: LimitName
): Effect.fn.Return<TokenBucket> {
  const config = RATE_LIMIT_CONFIG[name] as TokenBucket & { kind: string };
  if (config.kind !== "token bucket") {
    return yield* Effect.die(new Error(`${name} is not a token bucket`));
  }
  return config;
});

const bucketOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  name: LimitName,
  key: string | undefined
): Effect.fn.Return<BucketRow | null> {
  return (
    (yield* ctx.docs.all<BucketRow>(
      rateLimits,
      ctx.docs
        .sql`WHERE name = ${name} AND ${key === undefined ? ctx.docs.sql`limit_key IS NULL` : ctx.docs.sql`limit_key = ${key}`} ORDER BY creation_time LIMIT 1`
    ))[0] ?? null
  );
});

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

export const checkLimit = Effect.fnUntraced(function* (
  ctx: WriteContext,
  name: LimitName,
  { key, reserve = false }: LimitArgs = {}
): Effect.fn.Return<LimitResult> {
  return evaluate(
    yield* bucketOf(ctx, name, key),
    yield* bucketConfig(name),
    ctx.now,
    reserve
  ).status;
});

export const spendLimit = Effect.fnUntraced(function* (
  ctx: WriteContext,
  name: LimitName,
  { key, reserve = false }: LimitArgs = {}
): Effect.fn.Return<LimitResult> {
  const existing = yield* bucketOf(ctx, name, key);
  const { status, value } = evaluate(
    existing,
    yield* bucketConfig(name),
    ctx.now,
    reserve
  );
  if (status.ok) {
    if (existing) {
      yield* ctx.docs.patch(rateLimits, existing.id, { ts: ctx.now, value });
    } else {
      yield* ctx.docs.insert(rateLimits, { name, key, ts: ctx.now, value });
    }
  }
  return status;
});

import type {
  SignupMethod,
  SignupPlatform,
} from "@teak/shared/telemetry/analytics";
import { Effect } from "effect";
import { readSetting, settings } from "../../services/config";
import type { NewAccount } from "../auth/bootstrap";
import { startVaultSetup } from "../vault/setup";
import type { WriteContext } from "../writes/context";
import { insertDispatch, queueBackendEvent } from "../writes/outbox";

const isInternalAccount = (ctx: WriteContext, email: string) => {
  const address = email.trim().toLowerCase();
  if (address.startsWith("e2e-")) {
    return true;
  }
  const domain = address.slice(address.lastIndexOf("@"));
  return readSetting(ctx.env, settings.posthogInternalAccounts).some(
    (entry) => entry === address || (entry.startsWith("@") && entry === domain)
  );
};

export const setUpNewAccount = Effect.fnUntraced(function* (
  ctx: WriteContext,
  account: NewAccount
) {
  yield* startVaultSetup(ctx.vault, ctx.now);
  const platform = (account.platform ?? "unknown") as SignupPlatform;
  const method = account.method as SignupMethod | undefined;
  yield* queueBackendEvent(
    ctx,
    "user_signed_up",
    account.teakUserId,
    { platform, source: "auth", ...(method ? { method } : {}) },
    {
      email: account.email,
      is_internal: isInternalAccount(ctx, account.email),
      plan: "free",
      signed_up_at: new Date(ctx.now).toISOString(),
      signup_platform: platform,
      ...(method ? { signup_method: method } : {}),
    }
  );
  yield* insertDispatch(ctx, {
    kind: "addOnboardingCards",
    key: `addOnboardingCards:${account.teakUserId}`,
    params: { userId: account.teakUserId, createdAt: ctx.now },
  });
});

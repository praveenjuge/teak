import type {
  SignupMethod,
  SignupPlatform,
} from "@teak/convex/shared/analytics";
import type { NewAccount } from "../../auth/bootstrap";
import { vaultSetups } from "../../vault/schema";
import type { WriteContext } from "../context";
import { insertDispatch, queueBackendEvent } from "../outbox";

// A new account's first write in its vault (`linkWorkosUser`'s tail):
// `startVaultSetup`, `queueUserCreated`, and the onboarding cards Convex's
// `createDefaultCardsForUser` adds once the Core Worker has stored their
// files. Those go through the outbox (src/background/onboarding.ts).

/**
 * `isInternalAccount`: Teak's E2E accounts and the addresses or `@domain`s
 * in `POSTHOG_INTERNAL_ACCOUNTS`.
 */
const isInternalAccount = (ctx: WriteContext, email: string) => {
  const address = email.trim().toLowerCase();
  if (address.startsWith("e2e-")) {
    return true;
  }
  const domain = address.slice(address.lastIndexOf("@"));
  return (ctx.env.POSTHOG_INTERNAL_ACCOUNTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .some(
      (entry) =>
        entry === address || (entry.startsWith("@") && entry === domain)
    );
};

export const setUpNewAccount = (ctx: WriteContext, account: NewAccount) => {
  ctx.docs.insert(vaultSetups, {
    userId: account.teakUserId,
    startedAt: ctx.now,
  });
  const platform = (account.platform ?? "unknown") as SignupPlatform;
  const method = account.method as SignupMethod | undefined;
  queueBackendEvent(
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
  insertDispatch(ctx, {
    kind: "addOnboardingCards",
    key: `addOnboardingCards:${account.teakUserId}`,
    params: { userId: account.teakUserId, createdAt: ctx.now },
  });
};

import { Effect } from "effect";
import { identifyPostHogUser } from "@/lib/posthog-client";
import { useScoped } from "@/lib/scoped";

export function PostHogIdentify({
  email,
  teakUserId,
}: {
  email: string | undefined;
  teakUserId: string;
}) {
  useScoped(
    () =>
      Effect.sync(() => {
        identifyPostHogUser(teakUserId, email);
      }),
    [teakUserId, email]
  );

  return null;
}

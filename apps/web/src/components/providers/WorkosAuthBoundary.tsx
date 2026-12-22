import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { authGateAtom, runAuthGate } from "@/lib/authGate";
import { AuthNotice } from "./AuthNotice";

/** `lib/authGate.ts` for the React pages behind it. */
export function WorkosAuthBoundary({
  children,
  loading,
  userId,
}: {
  children: ReactNode;
  loading: ReactNode;
  userId: string;
}) {
  const { state } = useAtomValue(authGateAtom);
  useAppScoped(() => runAuthGate(userId), [userId]);
  if (state === "loading") {
    return loading;
  }
  return state === "open" ? (
    children
  ) : (
    <EffectView component={AuthNotice} props={{}} />
  );
}

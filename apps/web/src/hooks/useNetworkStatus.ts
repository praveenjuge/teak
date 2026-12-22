import { useAtomValue } from "@effect/atom-react";
import { onlineAtom } from "@/lib/network";

export const useNetworkStatus = () => ({ isOnline: useAtomValue(onlineAtom) });

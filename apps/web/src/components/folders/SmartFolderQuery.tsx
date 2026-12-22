import { EffectView } from "@/components/ui/EffectView";
import { SmartQueryChips } from "./SmartQueryChips";
import {
  type SmartFolderQueryProps,
  useSmartQueryChips,
} from "./useSmartQueryChips";

export function SmartFolderQuery(props: SmartFolderQueryProps) {
  return (
    <EffectView component={SmartQueryChips} props={useSmartQueryChips(props)} />
  );
}

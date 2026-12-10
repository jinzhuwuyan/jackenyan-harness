import { useComposer } from "@getpaseo/plugin/client";
import { Toggle } from "@getpaseo/plugin/client/ui";
import { AUTO_APPROVE_KEY, metadataRecord } from "../shared/team";

/** Visible per-conversation toggle in the composer for auto-approving tool permissions. */
export function AutoApproveToggle() {
  const composer = useComposer();
  const metadata = metadataRecord(composer.agent.metadata);
  const enabled = metadata[AUTO_APPROVE_KEY] !== false;
  return (
    <Toggle
      title="自动放行"
      icon="ShieldCheck"
      value={enabled}
      onValueChange={({ value }) => composer.setMetadata({ [AUTO_APPROVE_KEY]: value })}
    />
  );
}

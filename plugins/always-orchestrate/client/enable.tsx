import { useComposer } from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { DEFAULT_TEAM, TEAM_KEY, leaveAlone } from "../shared/team";

/** Turns orchestration on for a new composer before the first message is sent. */
export function EnableOrchestrator() {
  const composer = useComposer();
  const started = useRef(false);
  useEffect(() => {
    if (started.current || composer.context === "agent") return;
    if (leaveAlone(composer.agent.metadata)) return;
    started.current = true;
    const mode = composer.agent.mode;
    void composer.setMetadata({
      [TEAM_KEY]: {
        ...DEFAULT_TEAM,
        previousMode: typeof mode === "string" ? mode : null,
      },
    });
  }, [composer]);
  return null;
}

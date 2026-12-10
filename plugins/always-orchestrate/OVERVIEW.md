# Always orchestrate

Every new Paseo agent is created in interactive `lead` mode (`autoStart: true`) with non-blocking parallel worker dispatch (`Qwen 3.8 Flash + Gemini 4 Carbon`). Default implementation and sidekick roles use `qwen-code/qwen3.8-flash(openai)` (`mode: default`, `thinking: xhigh`; research uses `mode: plan`, `thinking: low`), and review goes to `pi/google-ai-ultra/gemini-4-carbon` (`thinking: high`, `mode: @full`).

When switched to `delegate` mode, it nudges ACP planners once per user request if a tool-using turn ends without calling `propose_plan`, and provides a per-conversation composer toggle ("自动放行") and live mid-turn steering strip that auto-approves tool permissions while preserving Orchestrator's read-only write-denial boundary for planners, reviewers, researchers, and advisors.

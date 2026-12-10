# 跨 Provider 席位

本仓库的正式分工以 Paseo `agentProfiles` 的 `notes` 为准。ACP 会话读不到插件注入的系统提示时，以这份文件为准。

- 决策：`cursor` / `gemini-4-neon` / `plan` / thinking `high`。只做方案取舍、证据核验和任务拆分，不改文件。
- 执行：`codebuddy-code` / `hy4flash` / `auto` / thinking `high`。只落实已经定下的方案，写文件和跑命令。
- 审查：`cursor` / `gpt-6.2-astra` / `plan`。只读核对 diff 和声明，与执行者不是同一个 Provider。
- 长上下文第二意见：`antigravity` / `gemini-4-hydrogen` / `plan`。只读调研，不替代决策席。
- 快跑检索：`minimax-code` / `m:minimax:MiniMax-M3.1-Flash:v:` / `plan`。只做初筛，不写最终结论。
- 补检索：`qwen-code` / `qwen3.8-flash(openai)` / `plan`。只读补充，不替代决策或执行。
- 禁止使用 provider `omp`。

编排走 Orchestrator（默认原生非 ACP 高频交互并发 `lead` 模式 + 原生无损 `steerActiveTurn` 后台调度）：
- Lead（主窗口）：优先选 Paseo 原生非 ACP 一等公民 Provider `opencode`（如 `google-ai-plan/gemini-4-carbon` / mode `build` / thinking `high`）或 `pi`（如 `google-ai-ultra/gemini-4-neon` / thinking `high`），运行中直接支持原生无损回合内 Steer，不强杀回合；保持极短回合，重活立刻通过 `dispatch_parallel`（如 MCP 工具被折叠则先 `tool_search` 查找 `dispatch_parallel`）并发派发并马上回到 `idle`；并行 `implementer` 默认自带 `autoReview` 且校验文件互斥；中途改方向用 `list_workers` / `steer_worker`（`queue` 走原生无损 `steer`，或单路 `interrupt`）/ `cancel_worker` 精准纠偏后台 Worker，不打断主窗口或其他并发路。
- Sidekick / Parallel Implementer：`qwen-code` / `qwen3.8-flash(openai)` / mode `default` / thinking `xhigh`（由 `always-orchestrate` 自动放行并支持权限钩子回合内 Steer；并行写文件时分配严格互斥的文件列表；Research 用同模型 mode `plan` / thinking `low`）。
- Reviewer：`pi` / `google-ai-ultra/gemini-4-carbon` / thinking `high`（跨 Provider 异构只读核对 diff，原生支持回合内 Steer）。
如手动切到 `delegate` 批处理模式，Planner 必须调用 `propose_plan` 提交计划（禁止使用 Cursor 内置 Create Plan 或写 `.plan.md`），并行实现用 Git worktree。

项目记忆在 Paseo Project memory 里。ACP 不会自动把记忆块放进系统提示，开工先调用 `project_memory_read`。规则写在本文件，不写进项目记忆。

# Windows 子进程与后台任务收尾规范

- **杀子进程必须清整棵进程树**：在 Windows 上通过脚本 `spawn` 外部 CLI（尤其经由 `cmd.exe` / `.cmd` / `.ps1` 包装的）时，禁止只调 `child.kill()`；清理必须先关闭 `child.stdin`，再用 `taskkill /PID <pid> /T /F` 终止整棵进程树，避免孙进程持有 stdout/stderr 管道导致命令永不退出。能直接调用真实 `.exe` 时优先不套 `cmd.exe`。
- **一次性探测/工具脚本必须硬超时并显式退出**：主流程结束后在 `finally` 中回收全部子进程树并显式调用 `process.exit(0)`，同时设置脚本级硬超时（默认 ≤ 30–60 秒），防止未回收句柄拖住事件循环。
- **非守护命令必设超时提醒**：凡是预期应自行结束的后台/长耗时命令，统一设置 `NotificationTimeoutSeconds`（如 30–60 秒），避免异常挂起无人察觉。
- **交付前强制检查后台任务清零**：结束回复前调用 `manage_task(list)` 核对；除明确需要保留的常驻守护进程外，凡已完成采样或不再需要的后台任务必须立即 `kill` 清理后再收尾。

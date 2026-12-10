# Paseo All-in-One Harness (Windows / Linux / macOS)

一键部署/对齐整套 Paseo 多 Agent 编排环境，原生支持 **Windows PowerShell (`.\bootstrap.ps1`)** 与 **Linux / macOS (`./bootstrap.sh`)** 跨平台复现，且 **Paseo 本体更新不受影响**。

## 为什么更新 Paseo 不受影响

- **零修改 Paseo 安装目录**：不改 `app.asar` 或内置插件；所有改动全部落在用户数据目录（`~/.paseo/`）和官方插件 API 上。
- **增量深合并 `config.json`**：自动备份（`config.json.bak.<timestamp>`）后按字段深合并，`agentProfiles` 按 `id` 幂等对齐，完整保留本机 `relay`、`cors`、`hosts`、`daemon-keypair`、插件设置以及 Paseo 新版本引入的任何字段。
- **跨平台无硬编码路径**：Windows `.cmd` 包装脚本使用 `%~dp0` 相对定位，Linux / macOS `.sh` 包装脚本使用 POSIX 相对路径并由 `bootstrap.sh` 自动将 `agents.providers` 命令重写为 `/bin/sh` 启动器，`config.template.json` 仅使用 `{{PASEO_HOME}}` 占位渲染。
- **幂等可重复运行**：升级 Paseo 后如果任何配置漂移，重新运行一遍 `.\bootstrap.ps1`（Windows）或 `./bootstrap.sh`（Linux / macOS）即可无损对齐。

## Zero-Secret 安全脱敏承诺（Git Hygiene）

本目录遵循严格的 **Zero-Secret（零密钥）** 开源安全标准，可安全提交至任意团队或公开 Git 仓库：

- **零敏感凭据入库**：仓库内**绝不存储**任何 API Key（`QWEN_API_KEY`、`MINIMAX_API_KEY`、`MONID_API_KEY` 等）、OAuth Token、个人 `relay` 节点、`hosts` 连接信息、密钥对或硬编码本机用户名路径。
- **仅做存在性预检**：`bootstrap.ps1` 与 `bootstrap.sh` 在预检阶段仅检查环境变量是否已设置，**绝不在终端或日志中打印任何密钥明文**。
- **Git 防泄漏与跨平台换行保护**：内置 `.gitignore`（自动拦截 `**/node_modules/`、`.env*`、`*.bak*`、`*.key`/`*.pem`、`*.secret*`、`credentials*.json`、`*token*.json` 等）与 `.gitattributes`（强制 `*.sh`/`*.mjs`/`*.ts`/`*.json`/`*.md` 保持 LF 换行，`*.ps1`/`*.cmd` 保持 CRLF 换行）。

## 包含内容

| 层级 | 内容 |
| --- | --- |
| 编排默认团队 (`always-orchestrate`) | 原生非 ACP 主控 + 高频交互并发 `lead` 模式（不锁 `plan`）：提供 `dispatch_parallel`（1–8 路非阻塞并发派发）、`list_workers`、`steer_worker`（单路 `queue`/`interrupt` 原生无损回合内纠偏）、`cancel_worker`；**Sidekick / Implementer / Research = `qwen-code/qwen3.8-flash(openai)`**（Implementer `default` / `xhigh`，Research `plan` / `low`）；**Reviewer = `pi/google-ai-ultra/gemini-4-carbon`**（`high`，跨 Provider 异构只读核对 diff，原生支持回合内 Steer）；保留 `delegate` 时的 `propose_plan` 兜底催办；全窗口工具权限自动放行 + 输入框「自动放行」开关 |
| 用量监控本地插件 (`hermes-usage`) | 本地同步至 `~/.paseo/local-plugins/hermes-usage`，上报 Provider 额度与状态 |
| Monid 免费社媒与工具网关 (`monid`) | 本地同步至 `~/.paseo/local-plugins/monid`：暴露 `monid_social`（17 个 `$0.00` Reddit / TikTok / YouTube 免费端点快捷通道）、`monid_discover`、`monid_inspect`、`monid_run`（自动处理 `202` 异步轮询与 `freeOnly` `$0.00` 保护锁）、`monid_wallet` |
| 跨生态便携 Skills (`skills/`) | `skills/monid-social/SKILL.md` 幂等双路同步至 `~/.agents/skills/monid-social`（OpenCode / Pi / Codex）与 `~/.claude/skills/monid-social`（Claude Code / CodeBuddy / Cursor），自动保护含 `.paseo-managed-files.json` 的官方托管 Skill |
| HTTP API 直调脚本与文档 | `scripts/monid-api.mjs`（跨平台零依赖 Node.js 20+ CLI，支持 Linux / macOS / Windows）、`scripts/Invoke-MonidApi.ps1`（Windows PowerShell 直调客户端）、`docs/monid-api-guide.md`（Paseo 用法 + TS/Python/Node/PS/curl 业务代码直调指南） |
| 托管插件 | `matteoeleouet/orchestrator`、`zhjiang22/agent-observatory`、`github:wlecki/paseo-project-memory` |
| 全局配置 (`config.template.json`) | `pluginsEnabled: true`、`daemon.mcp.injectIntoAgents: true`、8 个 `agentProfiles`（含 `快跑辅佐 Qwen 3.8 Flash` `xhigh`）、11 个 `agents.providers`（禁用 `omp`） |
| 跨平台独立 Runtime (`runtime/`) | 自动按需拉取 Node 24（仅当系统 Node < 22 时按 OS/Arch 拉取 `.zip` 或 `.tar.gz`），同步全部 7 个运行时包装（`minimax-code`、`qwen-code`、`pi`、`opencode-cli`、`hermes`、`amp-acp`、`openclaw` 的 `.cmd` / `.sh`），自动安装核心托管 npm 运行时 |
| 仓库规则模板 | `AGENTS.template.md` |

## 使用方法

### A. Linux / macOS (`./bootstrap.sh`)

```bash
# 1. 先做干跑预检（不改任何文件，校验模板与 POSIX 命令重写）
chmod +x ./paseo-harness/bootstrap.sh
./paseo-harness/bootstrap.sh --dry-run

# 2. 一键部署 / 对齐（新机器或 Paseo 更新后）
./paseo-harness/bootstrap.sh

# 3. 可选参数
./paseo-harness/bootstrap.sh --update-registry-plugins
./paseo-harness/bootstrap.sh --copy-agents-md-to "$HOME/projects/your-repo"
./paseo-harness/bootstrap.sh --skip-runtime
```

### B. Windows PowerShell (`.\bootstrap.ps1`)

```powershell
# 1. 先做干跑预检（不改任何文件）
.\paseo-harness\bootstrap.ps1 -DryRun

# 2. 一键部署 / 对齐（新机器或 Paseo 更新后）
.\paseo-harness\bootstrap.ps1

# 3. 可选参数
.\paseo-harness\bootstrap.ps1 -UpdateRegistryPlugins
.\paseo-harness\bootstrap.ps1 -CopyAgentsMdTo "C:\path\to\your\repo"
.\paseo-harness\bootstrap.ps1 -SkipRuntime
```

## 新机器手动补齐项（不进 Git）

1. 安装宿主 CLI 并完成登录：`paseo`、`git`、`node`（建议 >= 22；若 < 22 脚本会自动拉取隔离版 Node 24），以及按需安装各 Provider CLI（`cursor-agent`、`codebuddy`、`agy` 等）。
2. 配置本机用户级环境变量（按需设置，**切勿写入仓库文件**）：
   - `QWEN_API_KEY`（使用 `qwen-code` Provider 时必填）
   - `MINIMAX_API_KEY`（使用 `minimax-code` Provider 时必填）
   - `MONID_API_KEY`（推荐配置，供 `monid` 免费社媒插件、`scripts/monid-api.mjs` 与 `scripts/Invoke-MonidApi.ps1` 共用；可在 [app.monid.ai/access/api-keys](https://app.monid.ai/access/api-keys) 免费申请，或直接在 Paseo **Settings > Plugins > Monid API** 中填写；详见 [`docs/monid-api-guide.md`](docs/monid-api-guide.md)）

### Linux / macOS 环境变量持久化（`~/.zshrc` 或 `~/.bashrc`）

```bash
cat <<'EOF' >> ~/.zshrc
export QWEN_API_KEY="your_qwen_api_key"
export MINIMAX_API_KEY="your_minimax_api_key"
export MONID_API_KEY="monid_live_your_api_key"
EOF
source ~/.zshrc
```

### Windows 用户级环境变量持久化（PowerShell）

```powershell
[Environment]::SetEnvironmentVariable("QWEN_API_KEY", "your_qwen_api_key", "User")
[Environment]::SetEnvironmentVariable("MINIMAX_API_KEY", "your_minimax_api_key", "User")
[Environment]::SetEnvironmentVariable("MONID_API_KEY", "monid_live_your_api_key", "User")
```

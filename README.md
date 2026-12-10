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

## 动态插件恢复（备份即全量，不写死清单）

`bootstrap.ps1` / `bootstrap.sh` **不内置任何插件名单**，全部按目录内容动态发现，因此在一台机器上做的备份可以在 Windows / Linux / macOS 任意机器上完整复现：

- **Step 3（本地插件）**：枚举 `<harness>/plugins/<id>/paseo-plugin.json`（按字母序），把每个插件目录**完整镜像**到 `~/.paseo/local-plugins/<id>`：顶层文件全拷，子目录（`client/`、`server/`、`shared/`、`assets/`、`test/`、`tests/` 等）递归全拷；只剔除 `node_modules`、`.git`、`.DS_Store`、`Thumbs.db`、`*.log`、`*.bak*`、`.env*`。仅当目标缺 `node_modules/@getpaseo/plugin` 且存在 `package.json` 时才 `npm install --no-audit --no-fund`；仅当 `package.json` 真的定义了 `scripts.typecheck` 才执行 `npm run typecheck`，否则打印 `Skipping typecheck for <id> (no typecheck script in package.json)`——没有 `typecheck` 脚本的第三方本地插件不会中断 bootstrap。
- **Step 5（托管插件）**：读取 `managed-plugins.json`（由 `scripts/sync-harness.mjs` 从 `paseo plugin ls` 自动生成）逐条恢复；文件不存在或无可用条目时回退默认核心三件（`orchestrator`、`agent-observatory`、`project-memory`）。
  - **本地优先规则**：若某个 `id` 同时存在于 `<harness>/plugins/<id>/paseo-plugin.json`，则**跳过注册表安装/更新**，改由本地插件分支从 `~/.paseo/local-plugins/<id>` 安装或 reload，避免注册表版本覆盖本地开发版。
  - `enabled: false` 的条目直接跳过；缺 `source` 且未安装的条目告警跳过。
  - 已安装的插件默认**不动**，只有显式传 `-UpdateRegistryPlugins` / `--update-registry-plugins` 才执行 `paseo plugin update <id>`。

## 包含内容

| 层级 | 内容 |
| --- | --- |
| 编排默认团队 (`always-orchestrate`) | 原生非 ACP 主控 + 高频交互并发 `lead` 模式（不锁 `plan`）：提供 `dispatch_parallel`（1–8 路非阻塞并发派发）、`list_workers`、`steer_worker`（单路 `queue`/`interrupt` 原生无损回合内纠偏）、`cancel_worker`；**Sidekick / Implementer / Research = `qwen-code/qwen3.8-flash(openai)`**（Implementer `default` / `xhigh`，Research `plan` / `low`）；**Reviewer = `pi/google-ai-ultra/gemini-4-carbon`**（`high`，跨 Provider 异构只读核对 diff，原生支持回合内 Steer）；保留 `delegate` 时的 `propose_plan` 兜底催办；全窗口工具权限自动放行 + 输入框「自动放行」开关 |
| 用量监控本地插件 (`hermes-usage`) | 本地同步至 `~/.paseo/local-plugins/hermes-usage`，上报 Provider 额度与状态 |
| Monid 免费社媒与工具网关 (`monid`) | 本地同步至 `~/.paseo/local-plugins/monid`：暴露 `monid_social`（17 个 `$0.00` Reddit / TikTok / YouTube 免费端点快捷通道）、`monid_discover`、`monid_inspect`、`monid_run`（自动处理 `202` 异步轮询与 `freeOnly` `$0.00` 保护锁）、`monid_wallet` |
| 本地插件目录 (`plugins/`) | bootstrap **动态枚举** `plugins/*/paseo-plugin.json` 并全量同步，新增插件只需把目录放进 `plugins/`，无需改 bootstrap；备份脚本也会把 `~/.paseo/local-plugins/*` 里处于启用状态的本地插件回收到这里 |
| 托管插件清单 (`managed-plugins.json`) | 由 `scripts/sync-harness.mjs` 依据 `paseo plugin ls` 自动生成（`[{ id, source, enabled }]`），bootstrap 逐条恢复；缺省时回退 `matteoeleouet/orchestrator`、`zhjiang22/agent-observatory`、`github:wlecki/paseo-project-memory` |
| 跨生态便携 Skills (`skills/`) | `skills/monid-social/SKILL.md` 幂等双路同步至 `~/.agents/skills/monid-social`（OpenCode / Pi / Codex）与 `~/.claude/skills/monid-social`（Claude Code / CodeBuddy / Cursor），自动保护含 `.paseo-managed-files.json` 的官方托管 Skill |
| HTTP API 直调脚本与文档 | `scripts/monid-api.mjs`（跨平台零依赖 Node.js 20+ CLI，支持 Linux / macOS / Windows）、`scripts/Invoke-MonidApi.ps1`（Windows PowerShell 直调客户端）、`docs/monid-api-guide.md`（Paseo 用法 + TS/Python/Node/PS/curl 业务代码直调指南） |
| 双向备份与定时同步 | `scripts/sync-harness.mjs`（`~/.paseo` → 仓库的快照 + 零密钥门禁 + 推送）与 `scripts/install-backup-schedule.ps1` / `install-backup-schedule.sh`（OS 级零 token 定时任务） |
| 全局配置 (`config.template.json`) | `pluginsEnabled: true`、`daemon.mcp.injectIntoAgents: true`、8 个 `agentProfiles`（含 `快跑辅佐 Qwen 3.8 Flash` `xhigh`）、11 个 `agents.providers`（禁用 `omp`） |
| 跨平台独立 Runtime (`runtime/`) | 自动按需拉取 Node 24（仅当系统 Node < 22 时按 OS/Arch 拉取 `.zip` 或 `.tar.gz`），同步全部 7 个运行时包装（`minimax-code`、`qwen-code`、`pi`、`opencode-cli`、`hermes`、`amp-acp`、`openclaw` 的 `.cmd` / `.sh`），自动安装核心托管 npm 运行时 |
| 仓库规则模板 | `AGENTS.template.md` |


## 使用方法

### A. Linux / macOS (`./bootstrap.sh`)

```bash
# 1. 先做干跑预检（不改任何文件，校验模板与 POSIX 命令重写，并打印动态发现的本地插件清单
#    与 managed-plugins.json 的逐条 install / update / skip 决策）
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

## 双向自动备份与定时同步到 GitHub（`sync-harness.mjs` + 定时任务）

本目录是**双向**的：`bootstrap.*` 负责「仓库 → `~/.paseo`」的恢复方向，`scripts/sync-harness.mjs` 负责「`~/.paseo` → 仓库 → GitHub」的备份方向。两端使用同一套动态清单（`managed-plugins.json` + `plugins/*`），所以任何一台机器上新增的插件、运行时包装或配置，都能在另一台机器上一次 `bootstrap` 复原。

### 手动一次性备份并推送（跨平台，Windows / Linux / macOS 同一命令）

```bash
# 1) 预览：只做快照与脱敏扫描，不写文件、不提交、不推送
node scripts/sync-harness.mjs --dry-run

# 2) 正式备份：生成快照 -> 零密钥扫描 -> git commit -> push 到 GitHub
node scripts/sync-harness.mjs --push
```

`sync-harness.mjs` 会自动从 `~/.paseo` 抓取以下内容并落到仓库：

1. **全部已安装的 Paseo 注册表 / npm / Git 插件** → `managed-plugins.json`（`[{ "id", "source", "enabled" }]`，来源直接取自 `paseo plugin ls`，覆盖 `plugins.paseo.sh/...`、`npm:...`、`github:...` 三类安装源）。
2. **全部处于启用状态的本地插件**（`~/.paseo/local-plugins/*`）→ `plugins/<id>/`，与 bootstrap 的同步规则互逆（同样剔除 `node_modules`、`.git`、`.env*`、`*.log`、`*.bak*`、`.DS_Store`、`Thumbs.db`）。
3. **脱敏后的 `~/.paseo/config.json`** → `config.template.json`：剥离 `relay`、`cors`、`hosts` 与一切凭据字段，绝对路径统一改写成 `{{PASEO_HOME}}` 占位，由 bootstrap 在目标机器上按各自 `PASEO_HOME` 渲染。
4. **运行时包装与便携内容**：`runtime/*`（各 Provider 的 `.cmd` / `.sh` 包装与 `package.json`）、纳入版本管理的便携 skills（`skills/*`）、仓库规则模板 `AGENTS.template.md`。
5. **硬性 Zero-Secret / Zero-PII 门禁**：提交前扫描全部待写入内容，一旦发现 API Key、Token、本机用户名或私有 relay 域名即**中止 commit/push**并列出命中位置，宁可备份失败也不让秘密进仓库（与上文「Zero-Secret 安全脱敏承诺」一致，`.gitignore` / `.gitattributes` 为第二道防线）。

### 每日记忆归档与纯本地缓存（`cache-memories.mjs`，绝不上传 GitHub）

业务项目记忆（`project-memory` 插件数据）可能包含私有工作上下文，因此采用**纯本地独立缓存**，与上传到 GitHub 的环境配置严格物理隔离：

```bash
# 预览全项目记忆统计（不写文件）
node scripts/cache-memories.mjs --dry-run

# 生成今日记忆快照与最新检索索引（默认写入 ~/.paseo/memory-cache/，默认保留 90 天按日快照）
node scripts/cache-memories.mjs
```

- 按日历史快照与全景摘要：`~/.paseo/memory-cache/daily/YYYY-MM-DD/{SUMMARY.md, projects/...}`
- 最新镜像与结构化检索索引：`~/.paseo/memory-cache/latest/{SUMMARY.md, index.json, projects/...}`
- 安全护栏：`cache-memories.mjs` 内置 Git 仓库边界检测，若 `--cache-dir` 落在任何 Git 仓库目录内会直接拒绝执行。

### 定时自动备份（两种方式，按需二选一）

1. **Paseo 内置 Daemon Schedule**（跟随 Paseo 常驻进程，跨平台，无需额外系统服务）：
   ```bash
   paseo schedule ls        # 查看已登记的定时任务
   ```
   在 Paseo 的定时任务里登记一条 `node scripts/sync-harness.mjs --push` 即可复用 Daemon 的调度与日志。
2. **OS 级零 token 后台任务**（不依赖 Paseo 是否在跑，也不消耗任何 Agent token；纯 `git` + `node` 脚本）：
   ```powershell
   # Windows：注册计划任务（Task Scheduler），-Uninstall 卸载
   .\scripts\install-backup-schedule.ps1
   .\scripts\install-backup-schedule.ps1 -Uninstall
   ```
   ```bash
   # Linux / macOS：注册 cron（或系统定时器），--uninstall 卸载
   ./scripts/install-backup-schedule.sh
   ./scripts/install-backup-schedule.sh --uninstall
   ```

> 定时任务只跑 `sync-harness.mjs`，密钥始终留在本机的用户级环境变量 / `~/.paseo` 里，不进仓库、不进任务定义。恢复方向（新机器）仍需人工执行一次 `bootstrap.ps1` / `bootstrap.sh`，以确认 `agentProfiles` 与 provider CLI 登录状态符合预期。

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

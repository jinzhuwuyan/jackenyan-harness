# Google AI Ultra 30 天试点工具接入与 Agent Usage 手册

适用周期：**2026-12-09 ~ 2027-01-09**（Google AI Ultra 个人订阅用户在 7 款官方白名单第三方编程工具中使用独立月度共享额度调用 Gemini 4，不消耗 Antigravity / AI Studio / Gemini App 额度）。

> **隐私与条款提示**：通过 Google AI Ultra 个人订阅 OAuth 在第三方工具发起的推理请求遵循 Google [Gemini API Unpaid Services Terms](https://ai.google.dev/gemini-api/terms#unpaid-services)（提示词与输出可能被记录用于模型改进与人工审查）。处理机密或企业代码时，请切换到付费账单项目的 Gemini API Key。

---

## 1. 7 款试点工具接入现状总表

| 工具 | Paseo Provider ID | Windows 本机状态 | 启动方式 / 运行时 | Google AI Ultra 交互登录 | Gemini API Key 备选 |
| --- | --- | --- | --- | --- | --- |
| **Hermes Agent** | `hermes`（Paseo 内置 `hermes-provider`） | 已安装并挂载（v1.0.0 + `google` v1.0.2 + ACP） | `%LOCALAPPDATA%\hermes\bin\hermes.exe acp` | `hermes auth add google-ai-ultra` | `%LOCALAPPDATA%\hermes\.env` 配置 `GEMINI_API_KEY` 或 `GOOGLE_API_KEY` |
| **Pi** | `pi`（Paseo 内置） | 已安装并挂载（1.9.0） | `~/.paseo/runtime/node24` + `runtime/pi` | `run-pi.cmd` → `/login google-ai-ultra` | `/login` 选择 Google API Key 或设置 `GEMINI_API_KEY` |
| **OpenCode v2** | `opencode`（Paseo 内置） | 已安装并挂载（v2.5.1） | `~/.paseo/runtime/opencode-cli/.../opencode.exe` | `run-opencode.cmd` → `/connect` → `Google AI Ultra plan` | `/connect` → `Gemini API key` |
| **Amp** | `amp-acp`（ACP） | 已安装并挂载（CLI + `amp-acp` 0.13.0） | `~/.paseo/runtime/node24` + `runtime/amp-acp` | `amp login`（在 Amp 模型设置中关联 Google AI Ultra） | Amp 平台配额 / API 配置 |
| **OpenClaw** | `openclaw`（ACP） | 已安装并挂载（2026.12.7） | `~/.paseo/runtime/node24` + `runtime/openclaw` | `openclaw-cli.cmd models auth login --provider google` | `openclaw-cli.cmd onboard --auth-choice gemini-api-key` |
| **omp (Oh My Pi)** | `omp`（Paseo 内置） | 已升级至 `19.4.10`（已有配置保留） | `%LOCALAPPDATA%\omp\omp.exe` | `%LOCALAPPDATA%\omp\omp.exe login google-ai-ultra` | `omp login` 选择 Gemini API Key |
| **fx (Vercel Labs)** | `fx`（Paseo 内置 `fx-provider`） | **原生 Windows 不支持**（官方仅提供 macOS/Linux 二进制） | 需先安装 WSL2 Ubuntu（见第 4 节） | WSL 内 `fx login google` | WSL 内 `fx login google --api-key` |

> **编排规则提醒**：仓库 `AGENTS.md` 仍明确要求禁止在跨 Provider 编排席位（`agentProfiles`）中使用 `omp`，`omp` 仅作为已升级的独立可用工具保留。

---

## 2. 逐工具浏览器 OAuth 交互登录命令

Google AI Ultra OAuth（PKCE + ES256 DPoP）绑定本机设备且必须由用户在系统浏览器中同意授权，授权每 **7 天**到期需重新登录。在 PowerShell 中按需执行：

### Hermes Agent（默认优先 Google AI Ultra，同时支持 Gemini API Key）
```powershell
# 1) 个人 Google AI Ultra OAuth 登录（默认优先）
& "$env:LOCALAPPDATA\hermes\bin\hermes.exe" auth add google-ai-ultra

# 检查登录状态
& "$env:LOCALAPPDATA\hermes\bin\hermes.exe" auth status google-ai-ultra

# 2) 备选：使用 Gemini API Key（月度池 429 触顶或需要 Paid Terms 时）
# 在 $env:LOCALAPPDATA\hermes\.env 中添加 GEMINI_API_KEY=... 或 GOOGLE_API_KEY=...
# 然后在 Hermes 中切换模型/provider 为 gemini
```

### Pi
```powershell
& "$env:USERPROFILE\.paseo\runtime\pi\run-pi.cmd"
# 进入后输入：/login google-ai-ultra
# 授权完成后用 /model 选择 Gemini 4 模型
```

### OpenCode v2
```powershell
& "$env:USERPROFILE\.paseo\runtime\opencode-cli\run-opencode.cmd"
# 进入后输入：/connect → 选择 Google AI Ultra plan → Sign in with Google (AI Ultra)
```

### Amp
```powershell
& "$env:USERPROFILE\.amp\bin\amp.exe" login
# 完成 Amp 登录后在模型设置中连接 Google AI Ultra
```

### OpenClaw
> OpenClaw 的 `openclaw acp` 是 Gateway 桥接模式，使用前需先初始化并启动本地 Gateway（或安装 OpenClaw Windows Hub）。
```powershell
# 登录 Google AI Ultra（同时配置 OAuth 和 API key 时默认优先 Ultra 订阅）
& "$env:USERPROFILE\.paseo\runtime\openclaw\openclaw-cli.cmd" models auth login --provider google

# 如尚未初始化 Gateway，执行引导：
& "$env:USERPROFILE\.paseo\runtime\openclaw\openclaw-cli.cmd" onboard
```

### omp（独立使用）
```powershell
& "$env:LOCALAPPDATA\omp\omp.exe" login google-ai-ultra
```

---

## 3. Paseo Agent Usage（`hermes-usage` 插件）说明

- **插件目录**：源码位于 `paseo-harness/plugins/hermes-usage/`，部署目录为 `~/.paseo/local-plugins/hermes-usage`。
- **官方剩余额度 API 现状**：Google 官方试点文档（`ai.dev/connect`）明确说明 *“Where can I see my remaining quota? A usage meter is coming soon.”*；Hermes 官方 `google` 插件的 OAuth scope（`generative-language.peruserquota`）仅允许调用推理端点，触顶时仅返回 HTTP 429，目前不存在可预查剩余百分比的官方接口。
- **插件当前展示内容**：
  1. **Google AI Ultra 账号与 7 天授权有效期进度**（读取 `%LOCALAPPDATA%\hermes\credentials\google_accounts.json` 的非敏感元数据 `sub`/`email`/`refresh_token_expires_at`，绝不读出或记录密钥）；过期时自动提示 `expired` 并引导用 `hermes` 重登。
  2. **Hermes 本地近 30 天 Token 消耗**（使用 Node 24 内置 `node:sqlite` 只读查询 `%LOCALAPPDATA%\hermes\state.db` 的 `session_model_usage` 表，汇总 `input` / `cached` / `output` / `reasoning` 与调用次数，总 Token 作为可 pin 到侧边栏的 `UsageBalance` 展示）。
  3. **Gemini API Key 备选提示**：未登录 Google AI Ultra 但 `.env` 配有 `GEMINI_API_KEY`/`GOOGLE_API_KEY` 时，若本地有消耗则展示 30 天 Token，否则提示按量计费无订阅额度。
  4. **未来官方接口兼容**：每次刷新会 fail-open 探测 `hermes usage --provider google-ai-ultra --json`；一旦 Google 上线官方 usage meter 且 Hermes 接入，将自动优先展示官方百分比窗口。同时对 Hermes 配置为 Codex / Anthropic / OpenRouter 时透传 `hermes usage --json`。
- **刷新查看**：完成 `hermes auth add google-ai-ultra` 后，在 Paseo 界面点击 Agent Usage 刷新，或执行：
  ```powershell
  paseo usage ls --refresh
  ```

---

## 4. Vercel `fx` 的 WSL2 启用步骤（原生 Windows 暂不支持）

已核实 `https://fx.sh/setup.sh` 仅支持 `Linux` 和 `Darwin (macOS)`。若需接入 `fx`，在完成 WSL2 安装后执行：

1. 在管理员 PowerShell 安装 WSL2 Ubuntu（需重启）：
   ```powershell
   wsl --install -d Ubuntu
   ```
2. 进入 Ubuntu 安装并登录 `fx`：
   ```bash
   curl -fsSL https://fx.sh/setup.sh | bash
   ~/.local/bin/fx login google
   ```
3. 在 `~/.paseo/config.json` 的 `agents.providers` 下加入以下片段并执行 `paseo reload --json`：
   ```json
   "fx": {
     "command": [
       "wsl.exe",
       "-e",
       "bash",
       "-lc",
       "~/.local/bin/fx acp"
     ]
   }
   ```

# Monid Free Social API 接入与 HTTP API 直调指南

本指南回答三个核心问题：
1. **接入 Paseo 后怎么在任意 Agent 窗口里用？**（含 `$0.00` 免费额度保护开关）
2. **脱离 Paseo 后，自己的业务代码（Node.js / Python / PowerShell / curl）怎么直接调用 Monid HTTP API？**
3. **All-in-One 部署脚本（Linux / macOS `bootstrap.sh` 与 Windows `bootstrap.ps1`）怎么跨机器一键同步且不受 Paseo 更新影响？**

---

## 1. 获取免费 API Key 与配置环境变量

1. 打开 [Monid API Keys 管理页](https://app.monid.ai/access/api-keys) 注册/登录账号并点击创建 API Key（形如 `monid_live_...`）。
   > **注意**：Key 仅在创建时明文展示一次，请立即复制保存。新账号无需绑卡即可直接调用全部 17 个 `$0.00` 免费社媒接口。

2. **推荐方式 A1（Linux / macOS）：写入 `~/.zshrc` 或 `~/.bashrc`**（Paseo 本地插件、`scripts/monid-api.mjs` 及你自己的业务代码全部自动复用）：
   ```bash
   # 写入当前用户的 Shell 配置文件（持久化，不进 Git）
   echo 'export MONID_API_KEY="monid_live_你的密钥"' >> ~/.zshrc
   source ~/.zshrc

   # 如 Paseo 守护进程已在运行，重载插件即可读取新环境变量
   paseo plugin reload monid
   ```

3. **推荐方式 A2（Windows PowerShell）：配置 Windows 用户级环境变量**（Paseo 本地插件、`scripts/Invoke-MonidApi.ps1`、`scripts/monid-api.mjs` 及业务代码全部自动复用）：
   ```powershell
   # 写入 Windows 用户级环境变量（持久化，不进 Git）
   [Environment]::SetEnvironmentVariable("MONID_API_KEY", "monid_live_你的密钥", "User")

   # 让当前 PowerShell 窗口立即生效
   $env:MONID_API_KEY = [Environment]::GetEnvironmentVariable("MONID_API_KEY", "User")

   # 如 Paseo 守护进程已在运行，重载插件即可读取新环境变量
   paseo plugin reload monid
   ```

4. **备选方式 B：仅在 Paseo 桌面端内配置**
   打开 Paseo **Settings > Plugins > Monid API**，在插件设置界面填入 API Key 即可。

---

## 2. 在 Paseo 任意 Agent 窗口中的用法与 `$0.00` 保护开关（`freeOnly`）

### 跨 Provider 全窗口覆盖机制
- **原生非 ACP 窗口（OpenCode / Pi）**：直接获得 `monid` 本地插件注册的 5 个原生工具（`monid_social`、`monid_discover`、`monid_inspect`、`monid_run`、`monid_wallet`）以及插件自动注入的系统提示词。
- **ACP 窗口（Cursor / CodeBuddy / Qwen / MiniMax / Antigravity）**：ACP 协议不接收 `appendSystemPrompt`，因此 `bootstrap.sh`（Linux / macOS）与 `bootstrap.ps1`（Windows）同时把便携 Skill `monid-social` 同步到了 `~/.agents/skills/monid-social` 与 `~/.claude/skills/monid-social`。无论切换哪家模型，Agent 都知道 17 个免费社媒端点与标准调用顺序。

### 工具分工
| 工具名 | 费用 | 用途 |
| --- | --- | --- |
| `monid_social` | `$0.00` | 17 个免费社媒接口快捷通道（`provider: "sft"`）：先 `action: "inspect"` 看参数，再 `action: "run"` 拉数据 |
| `monid_discover` | `$0.00` | 自然语言搜索 Monid 全量 4,400+ 数据端点（支持只筛 `free` 免费端点） |
| `monid_inspect` | `$0.00` | 查看任意 `(provider, endpoint)` 的输入 JSON Schema、实时单价与注意事项 |
| `monid_run` | 按端点计费 | 执行指定端点（受 `freeOnly` 开关保护，且自动处理 HTTP `202` 异步轮询） |
| `monid_wallet` | `$0.00` | 查询当前 Key 绑定的工作区身份（`whoami`）与实时钱包余额（`balance` / `held`） |

### `$0.00` 免费额度保护开关（`freeOnly`）
- **默认开启（`freeOnly: true`）**：`monid` 插件默认锁定只允许运行 `$0.00` 免费端点（校验 `free` 标签 / 单价为 `$0` 并附加服务端 `maxCost: 0` 硬锁）。即使 Agent 搜到了付费爬虫，执行时也会被拦截，**零误扣费风险**。
- **如何解锁付费目录**：当你确实需要调用 Monid 平台上其余 4,400+ 付费工具（如 Exa 搜索、Firecrawl 网页抓取、TikHub 抖音/小红书/B站数据、Apollo 企业线索等）时，前往 **Paseo Settings > Plugins > Monid API** 将 `freeOnly` 关闭（可同时配置单次调用金额上限 `maxCost`）。

### 开箱测试 Prompt 示例
- **TikTok 爆款检索**：`用 Monid 免费搜最近热门的 "claude code tips" TikTok 视频，按播放量排序整理创作者、标题首句、播放量和链接。`
- **Reddit 社区舆情**：`用 Monid 搜索 Reddit 上本周关于 "opencode" 的热门帖子，并拉取排名前两篇帖子的高赞评论做观点归类。`
- **YouTube 字幕提取**：`用 Monid 搜 YouTube 上 "AI agent harness" 相关视频，提取前两条英文视频的 transcript 字幕，引用它们前 30 秒的开场钩子。`

---

## 3. 脱离 Paseo：在自己的业务代码中直调 Monid HTTP API

Monid 的本质是「Agent 工具层的 OpenRouter」——你的后端服务、定时爬虫或数据分析脚本可以直接请求其标准 REST API，无需依赖 Paseo。

- **Base URL**：`https://api.monid.ai`
- **鉴权 Header**：`Authorization: Bearer <MONID_API_KEY>`
- **请求格式**：`Content-Type: application/json`
- **关于 `x-workspace-id`**：使用 `monid_live_...` API Key 时，Key 本身已绑定工作区，**不需要**传 `x-workspace-id` 请求头（该头仅用于不含组织上下文的 OAuth JWT）。

### 3.1 标准调用三步曲：`discover` → `inspect` → `run`

1. **`POST /v1/discover`（免费查端点）**
   用自然语言搜索目录（加 `"tags": ["free"]` 可只看 `$0.00` 免费端点；Monid 同时提供新版语义卡片接口 `POST /v1/discover/endpoints`，请求字段为 `q`）。
2. **`POST /v1/inspect`（免费拿输入 Schema 与实时价格）**
   传入 `provider` 和 `endpoint`（例如 `{"provider": "sft", "endpoint": "/free/reddit/search"}`），返回 `input`（分位置给出 `body`、`queryParams`、`pathParams` 的 JSON Schema）、`price` 与 `notes`。
3. **`POST /v1/run`（执行端点）**
   - 传入 `provider`、`endpoint`、`input` 以及可选的 **`maxCost`**（传 `"maxCost": 0` 可在服务端强制锁定仅允许 `$0.00` 免费运行，一旦预估费用 > 0 直接返回 `400 MAX_COST_EXCEEDED` 且分文不扣）。
   - **`input` 参数层级说明**：根据 Monid OpenAPI 3.1 规范，`POST /v1/run` 的 `input` 按 `inspect` 返回的位置接收 `{"body": {...}, "queryParams": {...}, "pathParams": {...}}`。下方给出的 TS / Python / PowerShell 模板均内置了自动识别：既支持直接传复合结构，也支持传扁平对象并自动按 `inspect` 映射到对应位置。

### 3.2 同步返回 (`200`) vs 异步任务 (`202` + 轮询)

| 执行模式 | `POST /v1/run` HTTP 状态码 | 行为与处理方式 |
| --- | --- | --- |
| **同步端点**（如 `sft` 全部免费社媒接口、PDL 等） | `200`（或镜像上游的 `404`/`429`/`500`，超时为 `408`） | 响应体直接就是终态 Run 对象，结果在 `output` 字段中，**无需轮询** |
| **异步端点**（如 Apify 深度抓取任务等） | `202 Accepted` | 响应体返回 `runId` 与 `status: "READY"`；需每隔 2~5 秒请求 `GET /v1/runs/:runId`，直到 `status` 进入大写终态集合：`COMPLETED`、`FAILED`、`BLOCKED`、`STOPPED`、`TIMED_OUT` |

### 3.3 必看避坑：双状态判别（`status` vs `providerResponse.httpStatus`）

> **核心坑点**：`result.status === "COMPLETED"` **只代表调用生命周期走完（上游返回了 HTTP 响应）**，绝不等于拿到了有效业务数据！

每次拿到终态 Run 后，业务代码**必须同时检查两个字段**：

| `result.status` | `result.providerResponse.httpStatus` | 真实含义 | 是否扣费 |
| --- | --- | --- | --- |
| `"COMPLETED"` | `200` ~ `299` | **真正成功**，从 `result.output` 读取结构化数据 | 按端点单价计费（`sft` 为 `$0.00`） |
| `"COMPLETED"` | `404` | 目标帖子/视频/账号不存在、已删除或设为私密（无数据） | **不扣费（$0）** |
| `"COMPLETED"` | `400` / `429` / `5xx` | 上游参数拒绝、限流或上游故障，详情见 `providerResponse.error` | **不扣费（$0）** |
| `"BLOCKED"` | *(无)* | 被钱包余额、预算上限（Budget）或单次限额（Run Cap）拦截，原因见 `result.reason` | **不扣费（$0）** |
| `"FAILED"` / `"TIMED_OUT"` / `"STOPPED"` | *(无)* | Monid 基础设施错误、运行超时或主动停止 | **不扣费（$0）** |

---

### 3.4 完整可复制代码模板

#### A. TypeScript / Node.js（原生 `fetch`，含 `202` 自动轮询 + 双状态校验）

```typescript
const MONID_BASE_URL = "https://api.monid.ai";
const TERMINAL_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "STOPPED",
  "TIMED_OUT",
]);

export interface MonidRunOptions {
  provider: string;
  endpoint: string;
  /** 可传 { body?, queryParams?, pathParams? }，也可传扁平参数对象自动按 inspect 映射 */
  input?: Record<string, unknown>;
  /** 传 0 强制服务端锁定 $0.00 免费调用 */
  maxCost?: number;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
}

function getApiKey(): string {
  const key = process.env.MONID_API_KEY?.trim();
  if (!key) throw new Error("Missing MONID_API_KEY environment variable");
  return key;
}

async function resolveInput(
  apiKey: string,
  provider: string,
  endpoint: string,
  rawInput: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const keys = Object.keys(rawInput);
  if (keys.length === 0) return {};
  if (keys.every((k) => k === "body" || k === "queryParams" || k === "pathParams")) {
    return rawInput;
  }

  const inspectRes = await fetch(`${MONID_BASE_URL}/v1/inspect`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ provider, endpoint }),
  });
  if (!inspectRes.ok) {
    throw new Error(`Inspect failed (${inspectRes.status}): ${await inspectRes.text()}`);
  }
  const spec = (await inspectRes.json()) as { input?: Record<string, unknown> };
  const hasBody = Boolean(spec.input?.body);
  const hasQuery = Boolean(spec.input?.queryParams);
  const hasPath = Boolean(spec.input?.pathParams);

  if (hasQuery && !hasBody) return { queryParams: rawInput };
  if (hasPath && !hasBody && !hasQuery) return { pathParams: rawInput };
  return { body: rawInput };
}

export async function runMonidEndpoint<T = unknown>(opts: MonidRunOptions): Promise<T | null> {
  const apiKey = getApiKey();
  const pollTimeoutMs = opts.pollTimeoutMs ?? 60_000;
  const pollIntervalMs = opts.pollIntervalMs ?? 2_000;

  const input = await resolveInput(apiKey, opts.provider, opts.endpoint, opts.input);
  const payload: Record<string, unknown> = {
    provider: opts.provider,
    endpoint: opts.endpoint,
    input,
  };
  if (opts.maxCost !== undefined) payload.maxCost = opts.maxCost;

  const res = await fetch(`${MONID_BASE_URL}/v1/run`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  let run = (await res.json()) as Record<string, any>;
  if (!run.runId && !res.ok) {
    throw new Error(`Monid API error (${res.status} ${run.errorCode ?? ""}): ${run.message ?? JSON.stringify(run)}`);
  }

  // HTTP 202 异步任务自动轮询
  if (res.status === 202 || !TERMINAL_STATUSES.has(run.status)) {
    const deadline = Date.now() + pollTimeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
      const pollRes = await fetch(`${MONID_BASE_URL}/v1/runs/${encodeURIComponent(run.runId)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      if (!pollRes.ok) {
        throw new Error(`Poll failed (${pollRes.status}): ${await pollRes.text()}`);
      }
      run = (await pollRes.json()) as Record<string, any>;
      if (TERMINAL_STATUSES.has(run.status)) break;
    }
    if (!TERMINAL_STATUSES.has(run.status)) {
      throw new Error(`Polling timed out for runId=${run.runId} (status=${run.status})`);
    }
  }

  // 双状态校验：先看生命周期 status，再看 providerResponse.httpStatus
  if (run.status === "BLOCKED") {
    throw new Error(`Run blocked by workspace control: ${run.reason}`);
  }
  if (run.status !== "COMPLETED") {
    throw new Error(`Run ended with non-completed status: ${run.status} (runId=${run.runId})`);
  }

  const upstreamStatus: number = run.providerResponse?.httpStatus ?? 200;
  if (upstreamStatus === 404) {
    return null; // 目标无公开数据（不扣费）
  }
  if (upstreamStatus >= 400) {
    throw new Error(
      `Upstream provider HTTP ${upstreamStatus}: ${JSON.stringify(run.providerResponse?.error ?? run.output)}`,
    );
  }

  return (run.output as T) ?? null;
}

// 调用示例：$0.00 免费搜索 Reddit
// const data = await runMonidEndpoint({
//   provider: "sft",
//   endpoint: "/free/reddit/search",
//   maxCost: 0,
//   input: { query: "claude code" },
// });
```

#### B. Python（`requests`，含 `202` 自动轮询 + 双状态校验）

```python
import os
import time
from typing import Any, Dict, Optional
import requests

MONID_BASE_URL = "https://api.monid.ai"
TERMINAL_STATUSES = {"COMPLETED", "FAILED", "BLOCKED", "STOPPED", "TIMED_OUT"}
COMPOSITE_KEYS = {"body", "queryParams", "pathParams"}


def _headers() -> Dict[str, str]:
    api_key = os.environ.get("MONID_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing MONID_API_KEY environment variable")
    return {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }


def _resolve_input(provider: str, endpoint: str, raw_input: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not raw_input:
        return {}
    if set(raw_input.keys()).issubset(COMPOSITE_KEYS):
        return raw_input

    resp = requests.post(
        f"{MONID_BASE_URL}/v1/inspect",
        headers=_headers(),
        json={"provider": provider, "endpoint": endpoint},
        timeout=30,
    )
    resp.raise_for_status()
    schema_input = resp.json().get("input") or {}
    has_body = bool(schema_input.get("body"))
    has_query = bool(schema_input.get("queryParams"))
    has_path = bool(schema_input.get("pathParams"))

    if has_query and not has_body:
        return {"queryParams": raw_input}
    if has_path and not has_body and not has_query:
        return {"pathParams": raw_input}
    return {"body": raw_input}


def run_monid_endpoint(
    provider: str,
    endpoint: str,
    input_params: Optional[Dict[str, Any]] = None,
    max_cost: Optional[float] = None,
    poll_timeout_sec: int = 60,
    poll_interval_sec: float = 2.0,
) -> Any:
    headers = _headers()
    payload: Dict[str, Any] = {
        "provider": provider,
        "endpoint": endpoint,
        "input": _resolve_input(provider, endpoint, input_params),
    }
    if max_cost is not None:
        payload["maxCost"] = max_cost

    resp = requests.post(f"{MONID_BASE_URL}/v1/run", headers=headers, json=payload, timeout=60)
    run = resp.json()

    if "runId" not in run and not resp.ok:
        raise RuntimeError(f"Monid API error ({resp.status_code}): {run}")

    # HTTP 202 异步任务自动轮询
    if resp.status_code == 202 or run.get("status") not in TERMINAL_STATUSES:
        run_id = run["runId"]
        deadline = time.monotonic() + poll_timeout_sec
        while time.monotonic() < deadline:
            time.sleep(poll_interval_sec)
            poll_resp = requests.get(
                f"{MONID_BASE_URL}/v1/runs/{run_id}",
                headers=headers,
                timeout=30,
            )
            poll_resp.raise_for_status()
            run = poll_resp.json()
            if run.get("status") in TERMINAL_STATUSES:
                break
        if run.get("status") not in TERMINAL_STATUSES:
            raise TimeoutError(f"Polling timed out for runId={run_id} (status={run.get('status')})")

    # 双状态校验
    status = run.get("status")
    if status == "BLOCKED":
        raise RuntimeError(f"Run blocked: {run.get('reason')}")
    if status != "COMPLETED":
        raise RuntimeError(f"Run ended with status={status} (runId={run.get('runId')})")

    http_status = (run.get("providerResponse") or {}).get("httpStatus", 200)
    if http_status == 404:
        return None  # 目标无公开数据（$0 不扣费）
    if http_status >= 400:
        raise RuntimeError(f"Provider HTTP {http_status} error: {run.get('providerResponse')}")

    return run.get("output")


if __name__ == "__main__":
    # 示例：$0.00 免费搜索 YouTube 视频
    result = run_monid_endpoint(
        provider="sft",
        endpoint="/free/youtube/search",
        input_params={"query": "claude code"},
        max_cost=0,
    )
    print(result)
```

#### C1. 跨平台 Node.js CLI（Linux / macOS / Windows 通用：`paseo-harness/scripts/monid-api.mjs`）

```bash
# 1) 验证当前 Key 身份与工作区
node paseo-harness/scripts/monid-api.mjs --action whoami

# 2) 查看钱包可用余额与冻结金额 (held)
node paseo-harness/scripts/monid-api.mjs --action balance

# 3) 搜索免费社媒端点 (--free-only 自动过滤 tags=['free'])
node paseo-harness/scripts/monid-api.mjs --action discover --query "tiktok transcript" --free-only

# 4) 查看单个端点的输入 JSON Schema 与单价
node paseo-harness/scripts/monid-api.mjs --action inspect --provider sft --endpoint "/free/reddit/search"

# 5) 执行免费端点 (--free-only 附加 maxCost=0 零扣费保护，遇到 202 自动轮询)
node paseo-harness/scripts/monid-api.mjs --action run --provider sft --endpoint "/free/reddit/search" \
  --free-only --input '{"query":"claude code"}'
```

#### C2. Windows PowerShell（直接复用仓库 `paseo-harness/scripts/Invoke-MonidApi.ps1`）

```powershell
$script = ".\paseo-harness\scripts\Invoke-MonidApi.ps1"

# 1) 验证当前 Key 身份与工作区
& $script -Action whoami

# 2) 查看钱包可用余额与冻结金额 (held)
& $script -Action balance

# 3) 搜索免费社媒端点 (-FreeOnly 自动过滤 tags=['free'])
& $script -Action discover -Query "tiktok transcript" -FreeOnly

# 4) 查看单个端点的输入 JSON Schema 与单价
& $script -Action inspect -Provider sft -Endpoint "/free/reddit/search"

# 5) 执行免费端点 (-FreeOnly 附加 maxCost=0 零扣费保护，遇到 202 自动轮询)
& $script -Action run -Provider sft -Endpoint "/free/reddit/search" -FreeOnly `
  -InputJson '{"query":"claude code"}'
```

#### D. `curl` 原生命令行速查

```bash
# 1. Discover（免费检索）
curl -sS -X POST https://api.monid.ai/v1/discover \
  -H "Authorization: Bearer $MONID_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"query":"reddit search","tags":["free"],"limit":5}'

# 2. Inspect（免费读取 Schema 与价格）
curl -sS -X POST https://api.monid.ai/v1/inspect \
  -H "Authorization: Bearer $MONID_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"provider":"sft","endpoint":"/free/reddit/search"}'

# 3. Run（按 inspect 返回的 queryParams / body 传参；maxCost: 0 锁定免费）
curl -sS -X POST https://api.monid.ai/v1/run \
  -H "Authorization: Bearer $MONID_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"provider":"sft","endpoint":"/free/reddit/search","maxCost":0,"input":{"queryParams":{"query":"claude code"}}}'

# 4. 异步 202 轮询（仅当上一步返回 HTTP 202 时需要）
curl -sS https://api.monid.ai/v1/runs/01JGXYZABCDEFGHJKMNPQRSTVW \
  -H "Authorization: Bearer $MONID_API_KEY"

# 5. 查询钱包实时余额
curl -sS https://api.monid.ai/v1/wallet/balance \
  -H "Authorization: Bearer $MONID_API_KEY"
```

---

## 4. 17 个 `$0.00` 免费社媒端点速查表及配额规则

所有免费社媒端点统一归属 `provider: "sft"`（**Simple Free Tools**），单价均为 **`$0.00`**（标签 `["free"]`）：

### Reddit（5 个）
| Endpoint (`provider: "sft"`) | 功能说明 | 原常规参考价 | 免费层单价 |
| --- | --- | --- | --- |
| `/free/reddit/search` | 按关键词搜索全站公开 Reddit 帖子 | ~~$0.00030~~ | **$0.00** |
| `/free/reddit/subreddit-posts` | 获取指定 Subreddit 的 `hot` / `new` / `top` 帖子列表 | ~~$0.00034~~ | **$0.00** |
| `/free/reddit/post` | 获取单篇 Reddit 帖子的正文与互动元数据 | ~~$0.00045~~ | **$0.00** |
| `/free/reddit/comments` | 获取单篇 Reddit 帖子的评论（单次最多 25 条） | ~~$0.00054~~ | **$0.00** |
| `/free/reddit/user` | 获取 Reddit 用户的公开主页资料 | ~~$0.000792~~ | **$0.00** |

### TikTok（6 个）
| Endpoint (`provider: "sft"`) | 功能说明 | 原常规参考价 | 免费层单价 |
| --- | --- | --- | --- |
| `/free/tiktok/search` | 按关键词搜索公开 TikTok 视频 | ~~$0.00030~~ | **$0.00** |
| `/free/tiktok/profile` | 获取 TikTok 创作者公开主页资料 | ~~$0.00015~~ | **$0.00** |
| `/free/tiktok/videos` | 获取指定 TikTok 账号最新视频列表 | ~~$0.00015~~ | **$0.00** |
| `/free/tiktok/video` | 获取单条 TikTok 视频详情与互动统计 | ~~$0.00015~~ | **$0.00** |
| `/free/tiktok/comments` | 获取单条 TikTok 视频评论（单次最多 20 条） | ~~$0.00047~~ | **$0.00** |
| `/free/tiktok/transcript` | 提取 TikTok 视频口播字幕（Transcript） | ~~$0.00015~~ | **$0.00** |

### YouTube（6 个）
| Endpoint (`provider: "sft"`) | 功能说明 | 原常规参考价 | 免费层单价 |
| --- | --- | --- | --- |
| `/free/youtube/search` | 按关键词搜索 YouTube 视频 | ~~$0.00015~~ | **$0.00** |
| `/free/youtube/video` | 获取单条 YouTube 视频详情与统计 | ~~$0.00015~~ | **$0.00** |
| `/free/youtube/transcript` | 提取 YouTube 视频字幕（Transcript） | ~~$0.00051~~ | **$0.00** |
| `/free/youtube/comments` | 获取单条 YouTube 视频高赞评论（单次最多 20 条） | ~~$0.00015~~ | **$0.00** |
| `/free/youtube/channel` | 获取 YouTube 频道公开资料 | ~~$0.00015~~ | **$0.00** |
| `/free/youtube/channel-videos` | 获取 YouTube 频道最新上传视频列表 | ~~$0.00041~~ | **$0.00** |

### 配额与重置规则
- **社媒免费共享池**：**50 次/小时**、**200 次/天**（跨免费社媒端点按工作区共享，每天约可拉取 2,000–5,000 条帖子；单次评论上限：Reddit 25 条，TikTok / YouTube 20 条）。
- **全部免费工具总池**：**300 次/天**（跨 `sft` 下所有免费端点共享）。
- **重置时间**：每日 **00:00 UTC**（即北京时间每日 **08:00**）自动清零重置。
- **豁免规则**：仅限公开数据；无成本空结果以及私密/删除目标返回的 `404` 不扣费、不计入有效消费。超出免费额度后会返回 `429`（附 `Retry-After` 与常规付费替代端点提示）。

---

## 5. All-in-One（`bootstrap.sh` / `bootstrap.ps1`）跨平台同步机制说明

整套 Monid 插件、便携 Skill 与直调工具已纳入 `paseo-harness/bootstrap.sh`（Linux / macOS）与 `paseo-harness/bootstrap.ps1`（Windows）的幂等部署流水线，**零侵入 Paseo 安装目录，零密钥写入仓库，Paseo 客户端任意升级均不会丢失**：

1. **Step 1 环境预检**：自动检查 `MONID_API_KEY` 是否已在当前机器配置（仅做存在性检查、绝不回显密钥值；未配置时输出黄色提醒及两种设置入口，不会阻断无 Key 机器的基础部署）。
2. **Step 3 多本地插件全量同步与编译校验**：
   自动循环遍历 `paseo-harness/plugins/` 下的 `always-orchestrate`、`hermes-usage`、`monid`，将顶层清单/TS 配置/入口文件以及 `client/`、`server/`、`shared/`、`test/` 子目录递归同步到 `~/.paseo/local-plugins/<id>`，按需执行 `npm install` 并运行 `npm run typecheck` 确保类型零错误。
3. **Step 3b 跨生态便携 Skills 双路同步**：
   自动将 `paseo-harness/skills/monid-social` 幂等同步到：
   - `~/.agents/skills/monid-social`（供 OpenCode、Pi、Codex 等 `.agents` 生态读取）
   - `~/.claude/skills/monid-social`（供 Claude Code、CodeBuddy、Cursor 等扫描器读取）
   - **安全保护**：若目标目录含 `.paseo-managed-files.json`（Paseo 官方托管 Skill 标记），自动跳过并告警，绝不覆盖官方托管文件。
4. **Step 5 插件自动安装 / 热重载**：
   新机器首次执行自动 `paseo plugin install ~/.paseo/local-plugins/monid`；已有机器重复执行自动 `paseo plugin reload monid` 热更新生效。

### 换新电脑 / Paseo 升级后的 3 步复现命令

#### Linux / macOS

```bash
# 1. 设置一次用户级 API Key（仅新机器首次需要）
export MONID_API_KEY="monid_live_..."   # 建议写入 ~/.zshrc 或 ~/.bashrc

# 2. 干跑预检（不改任何文件，确认同步计划与 POSIX 命令重写）
chmod +x ./paseo-harness/bootstrap.sh
./paseo-harness/bootstrap.sh --dry-run

# 3. 正式一键对齐
./paseo-harness/bootstrap.sh
```

#### Windows PowerShell

```powershell
# 1. 设置一次用户级 API Key（仅新机器首次需要）
[Environment]::SetEnvironmentVariable("MONID_API_KEY", "monid_live_...", "User")

# 2. 干跑预检（不改任何文件，确认同步计划）
.\paseo-harness\bootstrap.ps1 -DryRun

# 3. 正式一键对齐
.\paseo-harness\bootstrap.ps1
```

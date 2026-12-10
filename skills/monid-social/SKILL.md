---
name: monid-social
description: >-
  Fetch public Reddit, TikTok, and YouTube social data (search, posts, videos,
  profiles, channels, comments, and spoken transcripts) for $0.00 via the Monid
  Free Social API, or discover, inspect, and call 4,400+ data endpoints through
  Paseo Monid plugin tools and the Monid HTTP API (https://api.monid.ai/v1/*).
---

# Monid Free Social API & HTTP Gateway

Use this skill whenever a task needs public **Reddit, TikTok, or YouTube** data (search, trending posts/videos, creator profiles, comments, or transcripts) or external data from the Monid tool catalog (`https://api.monid.ai`).

Works across **all** Paseo agents — including ACP sessions (Cursor, CodeBuddy, Qwen, MiniMax, Antigravity) and native sessions (OpenCode, Pi) — as well as standalone scripts.

---

## 1. The 17 `$0.00` Free Social Endpoints (`provider: "sft"`)

All free social tools live under provider slug **`sft`** (*Simple Free Tools*) and carry the `free` tag (`$0.00` per call):

### Reddit (5 endpoints)
| Endpoint | Purpose |
| --- | --- |
| `/free/reddit/search` | Search public Reddit posts by keyword |
| `/free/reddit/subreddit-posts` | List a subreddit's `hot`, `new`, or `top` posts |
| `/free/reddit/post` | Fetch a single Reddit post's full text and metadata |
| `/free/reddit/comments` | Fetch comments on a Reddit post (up to 25 comments/call) |
| `/free/reddit/user` | Fetch a Reddit user's public profile |

### TikTok (6 endpoints)
| Endpoint | Purpose |
| --- | --- |
| `/free/tiktok/search` | Search public TikTok videos by keyword |
| `/free/tiktok/profile` | Fetch a TikTok creator's public profile |
| `/free/tiktok/videos` | List a TikTok creator's latest videos |
| `/free/tiktok/video` | Fetch details and engagement stats for one TikTok video |
| `/free/tiktok/comments` | Fetch comments on a TikTok video (up to 20 comments/call) |
| `/free/tiktok/transcript` | Extract a TikTok video's spoken transcript |

### YouTube (6 endpoints)
| Endpoint | Purpose |
| --- | --- |
| `/free/youtube/search` | Search YouTube videos by keyword |
| `/free/youtube/video` | Fetch metadata and stats for one YouTube video |
| `/free/youtube/transcript` | Extract a YouTube video's transcript |
| `/free/youtube/comments` | Fetch top comments on a YouTube video (up to 20 comments/call) |
| `/free/youtube/channel` | Fetch a YouTube channel's public profile |
| `/free/youtube/channel-videos` | List a YouTube channel's latest videos |

### Free Tier Quotas & Billing Rules
- **Social pool**: **50 calls/hour**, **200 calls/day** shared across free social endpoints (~2,000–5,000 posts/day; up to 25 comments/call on Reddit, 20 on TikTok and YouTube).
- **All free tools pool**: **300 calls/day** shared across all `sft` free endpoints.
- **Daily reset**: Resets every day at **00:00 UTC**.
- **Empty & missing targets**: Public data only. Empty results or private/deleted/missing targets (`providerResponse.httpStatus: 404`) and upstream 4xx/5xx errors **do not count / are never charged**.

---

## 2. Using Paseo Monid Plugin Tools (Preferred Inside Paseo)

When the Paseo `monid` plugin tools are available in your tool list, prefer them over shell commands:

1. **`monid_social`** — Fast lane for the 17 `$0.00` social endpoints (`provider: "sft"`):
   - Always call with **`action: "inspect"`** first on an unfamiliar endpoint to read its exact `input` JSON Schema (`body` / `queryParams` / `pathParams`) and notes.
   - Then call with **`action: "run"`** and the matching `input`.
2. **`monid_discover`** — Free natural-language search across Monid's catalog (pass `freeOnly: true` or `tags: ["free"]` when you only want `$0.00` tools).
3. **`monid_inspect`** — Free schema & live price lookup for any `(provider, endpoint)` before running it.
4. **`monid_run`** — Execute `(provider, endpoint)` with `input`. Respects the plugin's `freeOnly` `$0.00` safety lock by default (configurable in **Paseo Settings > Plugins > Monid API**) and handles HTTP `202` async polling automatically.
5. **`monid_wallet`** — Check authenticated workspace identity (`whoami`) and live wallet `balance` / `held` funds.

---

## 3. Direct HTTP API Quick Reference (`https://api.monid.ai`)

Use direct HTTP calls (or `paseo-harness/scripts/Invoke-MonidApi.ps1`) when writing standalone application code or running in an environment without Paseo plugin tools.

- **Auth**: Read `$env:MONID_API_KEY` (create free at `https://app.monid.ai/access/api-keys`) and pass `Authorization: Bearer <MONID_API_KEY>` + `Content-Type: application/json`. Never echo or commit the key.
- **No workspace header needed**: API keys are workspace-bound (`x-workspace-id` is only for org-less OAuth tokens).

### Core Endpoints (`discover` -> `inspect` -> `run`)

| Step | Method & URL | Request Body | Notes |
| --- | --- | --- | --- |
| **Discover** | `POST https://api.monid.ai/v1/discover` | `{"query": "tiktok search", "tags": ["free"], "limit": 5}` | Free (`POST /v1/discover/endpoints` with `{"q": "..."}` also available) |
| **Inspect** | `POST https://api.monid.ai/v1/inspect` | `{"provider": "sft", "endpoint": "/free/tiktok/search"}` | Free; returns `input` (`body`, `queryParams`, `pathParams`), `price`, `notes` |
| **Run** | `POST https://api.monid.ai/v1/run` | `{"provider": "sft", "endpoint": "/free/tiktok/search", "maxCost": 0, "input": {...}}` | `maxCost: 0` enforces `$0.00` free-only server-side. Place fields under `input.body`, `input.queryParams`, or `input.pathParams` matching `inspect.input` |
| **Poll Async** | `GET https://api.monid.ai/v1/runs/:runId` | *(none)* | Poll when `POST /v1/run` returns HTTP `202` until `status` is `COMPLETED`, `FAILED`, `BLOCKED`, `STOPPED`, or `TIMED_OUT` |
| **Wallet** | `GET https://api.monid.ai/v1/wallet/balance` | *(none)* | Returns `{ balance: { value, currency }, held: { value, currency } }` (also `GET /v1/auth/whoami`) |

### Critical Dual-Status Rule on Run Results
`status === "COMPLETED"` only means the run lifecycle finished and the upstream provider responded — **not** that valid data came back! Always check **both**:
1. `result.status === "COMPLETED"` (vs `FAILED`, `BLOCKED`, `STOPPED`, `TIMED_OUT`).
2. `result.providerResponse.httpStatus` is `2xx` (e.g. `200` -> read `result.output`; `404` -> target post/user not found or private, `$0` billed).

### PowerShell CLI Helper
```powershell
# Inspect schema (free)
powershell -NoProfile -ExecutionPolicy Bypass -File "paseo-harness/scripts/Invoke-MonidApi.ps1" `
  -Action inspect -Provider sft -Endpoint "/free/reddit/search"

# Run free social endpoint ($0.00, auto-maps input & auto-polls HTTP 202)
powershell -NoProfile -ExecutionPolicy Bypass -File "paseo-harness/scripts/Invoke-MonidApi.ps1" `
  -Action run -Provider sft -Endpoint "/free/reddit/search" -FreeOnly `
  -InputJson '{"query":"claude code"}'
```

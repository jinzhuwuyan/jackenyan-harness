# Monid Social & Data API

Bridges the Monid Free Social API (17 `$0.00` endpoints across Reddit, TikTok, and YouTube) and the broader catalog of 4,400+ Monid HTTP data endpoints into every Paseo agent provider.

## How it works

When an agent session opens, the daemon hook injects five native Paseo agent tools (`monid_social`, `monid_discover`, `monid_inspect`, `monid_run`, and `monid_wallet`) together with a short usage hint. Because Paseo exposes plugin agent tools through its internal tool bridge, every configured coding agent provider receives the same Monid tools without per-provider MCP registration.

Calls run on the Paseo daemon host against the Monid REST API (`https://api.monid.ai`). Synchronous endpoints return structured JSON directly, and asynchronous `202` runs automatically poll `GET /v1/runs/:runId` every two seconds up to the configured timeout. When the `$0.00` safety guard is active, any non-`/free/` endpoint is inspected before execution and refused if its price is non-zero or unknown.

## Setup

Create a Monid API key at `https://app.monid.ai/access/api-keys`. Configure credentials in one of two ways:

- Set the `MONID_API_KEY` environment variable on the daemon host (on Windows, user-level `HKCU\Environment\MONID_API_KEY` is also detected automatically so CLI tools and Paseo can share one key).
- Or save an API key override in `Settings > Plugins > Monid API`.

Requires Paseo `0.20.2` or newer. Supports Windows, macOS, and Linux daemon hosts, and renders its settings screen across desktop, web, iOS, and Android clients.

## Capabilities, data, and limits

- Contributed tools:
  - `monid_social`: Runs or inspects the 17 `$0.00` Reddit, TikTok, and YouTube endpoints with automatic provider slug resolution and caching.
  - `monid_discover`: Searches Monid endpoints by natural-language query (`POST /v1/discover`, free).
  - `monid_inspect`: Reads input JSON schemas (`pathParams`, `queryParams`, `body`), pricing, and operator notes (`POST /v1/inspect`, free).
  - `monid_run`: Executes any `(provider, endpoint)` pair (`POST /v1/run`) with automatic `202` polling and `$0.00` guard enforcement.
  - `monid_wallet`: Checks key configuration, authenticated identity (`GET /v1/auth/whoami`), wallet balance (`GET /v1/wallet/balance`), and free-tier quota notes.
- Settings (`Settings > Plugins > Monid API`): enable or disable tool injection, enforce `Free Social Only ($0.00 guard)` (on by default), toggle injection for background workers, set an optional API key override, customize the base URL, and adjust the async polling timeout (`5` to `180` seconds).
- Data and privacy: the daemon reads `MONID_API_KEY` from its process environment (or `HKCU\Environment` on Windows) or host-scoped plugin settings, and sends tool queries and bearer authentication over HTTPS to the configured Monid API base URL. API keys are masked in status responses and never written to logs.
- Limits: Monid enforces workspace rate limits on free endpoints (currently 50 calls per hour and 200 calls per day across free social tools, 300 calls per day across all free tools, resetting at 00:00 UTC). Serialized JSON tool outputs larger than 36,000 characters are truncated to protect agent context windows.

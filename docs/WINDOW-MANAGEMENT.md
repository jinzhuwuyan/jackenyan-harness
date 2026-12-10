# Paseo 多窗口与会话治理速查手册

针对多 Agent 并发场景下“窗口多、Tab 标题截断难认、左侧栏平铺混乱”的痛点，本机与 `paseo-harness` 已部署完整的 **自动瘦身 + 语义命名 + 全局看板 + 树状/收件箱侧边栏** 组合方案。

---

## 一、 已部署插件矩阵与分工

| 插件 ID | 名称 | 核心解决痛点 | 入口位置 |
| --- | --- | --- | --- |
| `always-orchestrate` | 并发编排增强（本地） | ① `dispatch_parallel` 子 Worker 默认后台静默运行、跑完汇报后**自动归档**（零残留窗口）<br>② 顶层新会话首轮结束后**自动生成 `模块：核心动作` 中文短标题**<br>③ `Ctrl+K` 一键清理历史子窗口与批量重命名 | 自动生效 + `Ctrl+K` + 输入框上方 `Steer` 胶囊 |
| `roundreddot/better-paseo` | Better Paseo | **Tasks 全局看板**（跨项目全文搜对话、按状态筛选、一键标记已读/停止/归档、卡片菜单生成标题）+ 聊天工具步骤折叠 | 左侧栏顶部 **Tasks** 看板 |
| `zhjiang22/agent-observatory` | Agent Observatory | 原生简体中文总控台：未读结果队列、时间线、Token 统计、轮次摘要 | 左侧栏 **Agent Observatory** |
| `tomgrin10/follow-up` | Follow-up | 单一优先级收件箱：只把**等你拍板/批权限/待验收**的会话排在最前 | 左侧栏 **Follow-up** |
| `nightwatcher314/tree-sidebar` | Tree Sidebar | **主从树状折叠侧边栏**：子 Agent 自动折叠在发起它的父 Agent 下（跨 Worktree 也生效） | `Settings → Sidebar → Sidebar view` |
| `benthecarman/sidebar` | Better Sidebar | **Inbox 分层侧边栏**（`Pinned` / `Active` / `Snoozed` / `Settled` / `Hidden`），自带一键重新生成标题与闲置归档 | `Settings → Sidebar → Sidebar view` |
| `jiagenli/safe-tabs` | Safe Tabs | 安全关闭聊天 Tab，不误归档父会话、不打断后台子 Agent 编排 | 顶部 Tab 栏安全关闭操作 |
| `paseo-cafe/cafe` | Cafe | Paseo 应用内官方插件商店，无需命令行即可浏览与一键安装插件 | 左侧栏 **Cafe** |

---

## 二、 三步切换到最清爽界面

### 1. 切换左侧边栏视图（二选一推荐）
打开 **`Settings → Sidebar → Sidebar view`**：
- **重度主从并发编排** → 选 **`Tree Sidebar`**（所有子任务自动缩进折叠在主 Agent 下）。
- **多项目并行跟进** → 选 **`Better Sidebar`**（按置顶 / 活跃 / 已沉淀分层，未读完成项自动高亮，运行中/已读项视觉弱化）。

### 2. 用全局看板代替挨个点 Tab
- 想**全文搜索某段对话在哪个窗口**或批量归档 → 点左侧栏 **`Better Paseo (Tasks)`** 看板。
- 只想看**哪些 Agent 跑完了或正等你回复** → 点左侧栏 **`Follow-up`** 或 **`Agent Observatory`**。

### 3. `Ctrl + K` 全局快捷治理（Command Center）
随时按 **`Ctrl + K`** 输入关键字可执行：
- **`一键归档已完成的子 Agent 窗口`**：批量清理所有非运行态的 `[research]` / `[implementer]` / `[auto-review]` 子窗口。
- **`智能重命名截断的会话标题`**：把所有仍显示首句前 60 字截断的顶层会话批量提炼为 `模块：核心动作` 短标题。

---

## 三、 日常最佳实践

1. **一独立主题 = 一 Workspace**：新开完全无关的话题时，新建一个 Local（共享目录）或 Worktree（隔离分支）Workspace，避免在同一个 Workspace 里堆几十个无关 Tab。
2. **原生中文标题已自动配置**：`~/.paseo/config.json`（`agents.metadataGeneration.instructions`）与仓库根目录 `paseo.json` 已统一配置为 `14 字以内「模块：核心动作」简体中文短标题`。

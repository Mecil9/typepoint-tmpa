# TypePoint Multi-Agents (`tmpa`)

> **面向真实软件交付的多智能体指挥中枢（`v0.1.1`）** —— 在你常用的桌面端或 CLI 对话框（Antigravity、Claude Code、Codex、Cursor、WorkBuddy）直接担任总控：内置零终端体检（`doctor`）与自动触发的 `grill-me` 需求/变更对齐、`docs/PROJECT-PLAN.md ↔ .tmpa/hub.db` 双向增量同步 + Task DAG 依赖编排、跨平台 `headless` 无头直驱各家模型 CLI、后台 `@deputy` 零 Token 巡检 + 结构化 Mailbox、双向 Web 指挥大屏，以及每任务独立 Git Worktree 隔离开发与 `Pass` 安全 `--no-ff` 本地合入。

[English](README.md) · Apache-2.0 开源协议 · **零运行时依赖**（`dependencies: {}`） · Node `>= 22.13.0`

---

## 0→1 一句话启动（复制发给你的 AI Agent）

**无需你自己开终端或手写配置文件**，在新项目或现有项目里把下面这段话直接发给你正在使用的 AI Agent（Antigravity、Claude Code、Codex、Cursor、WorkBuddy 等）即可：

```text
请帮我在当前项目接入并启动 TypePoint Multi-Agents（github:Mecil9/typepoint-tmpa），全程由你执行：
1. 先跑 `npx -y github:Mecil9/typepoint-tmpa doctor --json --lang zh` 检查环境（无仓库或缺初始提交先问我再 `--fix-empty-git`，无 tmux/herdr 默认走 `headless`）；
2. 运行 `npx -y github:Mecil9/typepoint-tmpa install --lang zh --mcp` 安装 `tmpa` 总控技能、内置 `grill-me` 技能与 MCP 配置；
3. 初始化项目（`--lang zh --runtime headless --max-workers 3`）并在后台拉起 Web 指挥大屏（`up`，默认自动分配随机 5 位空闲端口，多项目互不冲突），把地址贴给我；
4. 立即自动进入内置 `grill-me` 需求访谈（每次只问 1 题并给推荐选项），梳理目标、里程碑、任务依赖与团队分工并同步写入 `docs/` 后开工。
```

更多双语一键模板见 [`plugins/universal/bootstrap.zh.md`](plugins/universal/bootstrap.zh.md)。

---

## 30 秒开箱仿真体验

无需安装任何外部 CLI 或填写 API Key，一行命令即可体验 60fps Obsidian 光学星图指挥大屏、多智能体交叉审查流转、人类聚焦验收队列与时间轴回放：

```sh
npx -y github:Mecil9/typepoint-tmpa demo
```

---

## 五层系统架构

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  L1 · 司令部（桌面端总控插件）                L1' · 战情室（Web 指挥大屏）     │
│  [Antigravity] [Claude] [Codex]              [科幻光环引擎] [聚焦队列 1/N]    │
│  [DeepSeek Harness] [Cursor]                 [功能矩阵] [团队面板] [回放/TV]  │
└──────────────────────┬───────────────────────────────────────▲───────────────┘
                       │ MCP (tmpa mcp)                        │ REST + SSE (/api/stream)
                       ▼                                       │
┌──────────────────────────────────────────────────────────────────────────────┐
│  L2 · 中枢内核：typepoint-tmpa（Node >= 22 · 零运行时依赖）                   │
│  ├── 内置 MCP Server（init / plan / import / team / dispatch / ask_human 等） │
│  ├── 确定性交付状态机（一代理一活、禁止自审、打回返工、人类门禁）              │
│  ├── 运行时编排器（自动驱动 herdr / tmux 开面板拉起 CLI、支持断点续接）        │
│  ├── 人类聚焦中心（一次只推一张待验收/决策卡 + 截图对话浮窗）                 │
│  └── 诚实监控与回放引擎（木桶新鲜度熔断、45/90 分钟静默预警、时间轴回放）      │
└──────────────┬───────────────────────────────────────────────┬───────────────┘
               │ 统一 Repository 接口                           │ Adapter 接口
               ▼                                               ▼
┌───────────────────────────────────────────┐  ┌───────────────────────────────┐
│  L3 · 数据存储层（.tmpa/hub.db）          │  │  L4 · 后台车间与通知出口       │
│  · Node 原生内置 node:sqlite（WAL 模式）  │  │  ├── 终端编排：herdr / tmux   │
│  · 单文件原子事务，多进程安全并发          │  │  ├── 模型 CLI：Claude/Codex/  │
│  · 引用仓库内只读 Markdown 需求文档       │  │  │   DeepSeek/Gemini/pi 等   │
│  · 一键导出 ROADMAP.md / REPORT.md 进 Git │  │  └── 通知出口：桌面 / Webhook │
└───────────────────────────────────────────┘  │      / ★ TypePoint 硬件联动   │
                                               └───────────────────────────────┘
```

---

## 核心特性（v0.1.1 P0 + 多项目端口隔离）

1. **Agent-First 零手工配置与 `tmpa doctor`**：用户无需手写 JSON/YAML。通过 `doctor` 自动识别 Node `>= 22.13`、Git HEAD 与本机已装模型 CLI；缺失 `herdr`/`tmux` 时自动降级至零依赖 `headless` 直驱，并支持 WorkBuddy、Antigravity、Claude Code、Codex 等跨宿主一键接入。
2. **内置自动触发 `grill-me` 需求/变更闸门**：识别到新需求或范围变更意图时自动启动逐题依赖追问（带 `--skip-grill` 逃生阀），并与 `docs/PROJECT-PLAN.md`、`docs/ARCHITECTURE.md` 及 `.tmpa/hub.db` 双向增量同步（保留非托管段落与在制任务进度）。
3. **Task DAG + `headless` 并发直驱与单模型多角色隔离**：支持 `dependsOn` 依赖解锁、并发上限控制（默认 `maxConcurrentWorkers=3`）、无多模型时的单模型多角色会话隔离，以及交互阻塞（trust/登录/缺少 API Key）严格转 `blocked` 红线；另支持 `--runtime orca`：通过本机 `orca` CLI 在 Orca 里为每个成员开代理标签页（`orca agent launch`）、用 Orca 邮件派单（`orca orchestration send`）并读取实时状态。
4. **`@deputy` 零 Token 守护 & 结构化 Mailbox**：常驻 `@deputy` Watcher 自动冒泡派单、监听 `worker_done` / `escalation` / `question` 三态信号指派独立 `@rv`（严禁自审）、触发 45 分黄警 / 90 分红警静默巡检与按需分诊。
5. **双向 Web 指挥大屏 + Worktree 安全本地合入**：浏览器大屏支持 `orchestratorInbox` 双向问答与可点选 `grill-me` 选项卡、空项目就绪引导态；开发单全走独立 `.tmpa/worktrees/t-<id>` 工作树，人类验收 `Pass` 自动 `--no-ff` 安全本地合入并清理（冲突自动 `merge --abort` 转 `blocked`，**绝不自动 `git push`**），支持 `tmpa continue` 断点续接与 [TypePoint](https://typepoint.app) 硬件通知联动。

---

## 快速上手

### 环境要求
- **Node.js >= 22.13.0**（使用内置 `node:sqlite`，零编译、零外部运行时依赖）
- **Git**（用于任务级隔离 Worktree 与安全本地合入；`herdr` / `tmux` / Orca 为完全可选）

### 在 Orca 中运行（`--runtime orca`）

在 Orca 的终端或对话里运行 `tmpa doctor` 会识别 Orca 并推荐 `orca` 底座。`tmpa init --runtime orca` 后：

- `team apply`：项目根目录若尚未加入 Orca 会自动 `orca repo add`，然后每个成员用 `orca agent launch --surface terminal` 开一个代理标签页，角色 brief 随 `--prompt` 一起下发，面板 ID 即 Orca 终端句柄（`term_…`）。
- `dispatch` / `tmpa_dispatch`：用 `orca orchestration send` 给成员发派单邮件（对话型代理用 `orca agent send`）。
- 状态读取 `orca terminal show|list` + `orca agent list`；改名 `orca terminal rename`；`team remove` 只关闭 tmpa 自己开的终端（`orca terminal close --terminal`）；通知写到工作区卡片（`orca worktree set --comment --unread`）。
- 限制：Orca 按自己的「设置 → Agents」启动代理，只透传 `--model`，其余 CLI 参数（如 `permission: auto`）会以警告形式提示未生效；对话型代理无法用 CLI 关闭；终端句柄在 Orca 重启后失效（`tmpa continue` 会如实报告面板丢失）。

### 从 GitHub 安装与一键接入桌面总控

```sh
npm install -g github:Mecil9/typepoint-tmpa#v0.1.1
tmpa install --lang zh --mcp
```

`tmpa install` 只写入带管理标记（`tmpa:managed`）的入口文件，绝不覆盖用户原有配置，并在合并 MCP 配置前自动生成 `.bak` 备份；各平台配置模板也可在 [`plugins/`](plugins/) 目录查看。

### 已有项目怎么接入 tmpa

`tmpa` 核心不绑定任何特定仓库的目录结构。已有项目按以下四步即可安全接入，且默认**只观测、不自动派单**（`autoDispatch: false`）：

1. **初始化项目目录**（可放在独立观察目录，不污染原代码仓）：

   ```sh
   mkdir my-project-hub && cd my-project-hub
   tmpa init --name my-project --lang zh --runtime mcp
   ```

2. **配置 `.tmpa/config.json`（多仓 Git、原型/功能图目录、知识库、测试卡与流程门禁）**：

   ```json
   {
     "goal": "本阶段目标一句话描述",
     "currentMilestone": "m2",
     "autoDispatch": false,
     "gitRepos": [
       { "id": "main", "name": "主仓", "path": "/abs/path/to/repo" }
     ],
     "diagramDirs": [
       { "id": "arch", "label": "架构与流程图", "path": "/abs/path/to/diagrams" }
     ],
     "prototypeDirs": [
       { "id": "ui", "label": "界面原型", "path": "/abs/path/to/prototypes" }
     ],
     "kbRoots": [
       { "id": "docs", "label": "文档库", "path": "/abs/path/to/docs" }
     ],
     "testCardDirs": [
       { "id": "cards", "label": "实测卡", "path": "docs/test-cards" }
     ],
     "workflowGates": {
       "prdPaths": ["docs/PRD.md"],
       "archPaths": ["docs/ARCHITECTURE.md", "/abs/path/to/diagrams"]
     }
   }
   ```

3. **用通用 JSON 导入包导入存量数据**（支持 `plan`、`milestones`、`tasks`、`issues`、`events`、`kb`、`reports`、`tokenUsage`、`pageProgress`、`fieldTestCards`、`prototypeReviews`、`sources`）：

   ```sh
   # 先 dry-run 预览，再幂等写入 .tmpa/hub.db
   tmpa import ./bundle.json --dry-run
   tmpa import ./bundle.json

   # 也支持直接扫描 Markdown 清单 / GitHub Issues / 旧版 .tpma
   tmpa import TODO.md --dry-run
   tmpa import github --dry-run
   tmpa import .tpma --type legacy
   ```

   - 完整字段规范见 [`docs/IMPORT-FORMAT.md`](docs/IMPORT-FORMAT.md)。
   - 真实复杂项目转换参考实现见 [`examples/importers/typepoint-legacy/`](examples/importers/typepoint-legacy/)（含全量转 bundle、增量日报/Token 导入、实测卡导入）与 [`examples/importers/markdown-board-migrator.mjs`](examples/importers/markdown-board-migrator.mjs)。

4. **启动中枢面板与日常协作**：

   ```sh
   tmpa serve --port 38546
   # 登记待确认原型稿（支持深链接 #/pages/proto/<文件名> 与中枢内直接回复）
   tmpa prototype register --title "设置页确认稿" --author design --file /abs/path/to/confirm.html
   # 随时导出可读的 ROADMAP.md 与 REPORT.md
   tmpa export md
   ```

> **安全说明**：接入已有项目或执行 `tmpa import` 时，系统默认写入 `autoDispatch: false`，不会主动向任何终端/面板发送派单指令；需要全自动编排时再显式开启。

---

## 本地开发与验证

```sh
npm install
npm run build
npm test
npm run demo
```

基于 [Apache License 2.0](LICENSE) 开源。

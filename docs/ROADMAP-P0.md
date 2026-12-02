# TypePoint Multi-Agents (`tmpa`) P0 开发路线图与任务卡

> **权威需求基线**：[PRD.md](PRD.md)  
> **P0 总目标**：实现 **单项目一 `tmpa` 后台** 从 0 开始自驱安装、内置 `grill-me` 需求访谈/变更评审、三层智能体无头并行执行、`docs/` 与 `.tmpa/hub.db` 双向同步、双向 Web 指挥大屏，以及 Git Worktree 隔离开发 + 独立审查 + 人类验收安全本地合入。

---

## 1. 里程碑规划与实施顺序

| 里程碑 | 包含工作包 | 阶段验收标准 |
|---|---|---|
| **M1 · 从 0 立项与资产立库** | **WP-1** + **WP-2** | 任意 Agent 对话窗贴入通用指令后即可完成 `doctor` 体检、托管安装双语 `tmpa` + 内置 `grill-me`、自动触发需求访谈/变更评审，并将目标/里程碑/计划/架构草图双向写入 `docs/` 与 `.tmpa/hub.db`，拉起大屏 |
| **M2 · 无头直驱与 `@deputy` 守护** | **WP-3** + **WP-4** | 无需 `herdr`/`tmux` 即可直接 spawn 本机已装模型 CLI（单模型亦可隔离角色与独立会话，默认并发上限=3），由后台 `@deputy` Watcher 自动巡检心跳、静默告警、推进冒泡队列与审查流转 |
| **M3 · 双向大屏与 Worktree 合入** | **WP-5** + **WP-6** | Web 大屏对话/问题派单/KB 提问/打回真实唤醒总控（含 `grill-me` 选项交互回写）；开发单全走独立任务 Git Worktree，验收 `Pass` 自动本地安全合入主分支，支持重启 `continue` 续接 |

> **编排范式融合（借鉴 `stablyai/orca`，保持 `tmpa` 零依赖轻内核）**：
> - **Task DAG（`dependsOn`）**：`PlanItem` 与 `Task` 显式声明前置依赖，上游 `done`/`Pass` 后自动解锁下游派发（WP-2 + WP-4）；
> - **结构化 Inter-Agent Mailbox**：Worker 上报语义收敛为 `worker_done` / `escalation` / `question` 三类信号，直接喂给 `@deputy` Watcher 与人类聚焦队列（WP-4 + WP-5）；
> - **显式 Decision Gate（决策门）**：范围变更、本地合并、冲突异常自动挂起为结构化审批卡进入人类聚焦队列（WP-5 + WP-6）；
> - **标准 Git Worktree 生命周期**：`create -> isolated run -> diff review -> local --no-ff merge -> cleanup`（WP-6）；
> - **可选 `orca`（`orca-mcp`）Runtime Adapter 预留位**：在 WP-3 `RuntimeAdapter` 抽象中预留 `'orca'` 扩展点（完整 `orca-mcp` 桥接排入 P0.5/P1），让已有 Orca 用户也能无痛外挂 `tmpa` 作为缺失的指挥大屏。

---

## 2. P0 工作包任务卡（WP-1 ~ WP-6）

### WP-1：通用跨宿主 Skill 包、内置自动触发 `grill-me` 引擎与 `tmpa doctor` `[已实现]`

- **前置依赖**：无（M1 首发任务）
- **目标范围**：
  1. 在仓库内部原生集成双语 **`grill-me` 需求访谈与变更评审 Skill**，并在总控手册中固化「提出新需求 / 改变既有需求时自动启动」规则与轻量逃生阀；
  2. 新增 `tmpa doctor` 命令与 MCP 工具，完成跨平台零终端环境体检（含空仓初始基线提交引导）；
  3. 补齐通用提示词模板与 **WorkBuddy** 及同类 Agent 的宿主接入支持。
- **代码落点与接口变更**：
  - `commands/grill.zh.md` & `commands/grill.en.md`（**新增**）：内置 `grill-me` 操作规范，包含：
    - 场景 A（新项目 / 新需求）：先扫描代码库 → 按依赖设计树每次只问 1 题 + 提供推荐项 → 收敛目标、边界、里程碑、`PlanItem` 与架构草图；
    - 场景 B（变更既有需求）：先核对 `.tmpa/hub.db` 在制任务、活跃 worktree 与 `docs/` → 逐题确认在制任务保留/暂停/废弃策略、里程碑顺延与验收标准修订 → 刷新库表并通知 `@deputy`；
    - 逃生阀规则（纯文案/局部小修或用户明确跳过时合并为摘要确认）。
  - `commands/tmpa.zh.md` & `commands/tmpa.en.md`（**更新**）：增加「0→1 自检启动流程」与「内置 `grill-me` 自动触发钩子」段落，禁止总控跳过需求消歧直接派单写代码。
  - `src/install/installer.ts` & `plugins/`（**更新**）：`installEntries` 支持下发托管 `grill-me` 伴随文件或内联章节；补充 WorkBuddy / 通用 Agent 一键引导片段。
  - `src/cli.ts` & `src/mcp/server.ts`（**新增**）：新增 `tmpa doctor [--json] [--fix-empty-git]` 与 MCP 工具 `tmpa_doctor`（检测 Node `>= 22.13.0`、Git 仓与 HEAD 提交状态、本机模型 CLI 列表、`herdr`/`tmux` 可用性，并推荐降级/并发策略）。
- **测试向量与验收标准**：
  - `test/doctor.test.ts`：覆盖 Node 版本校验、空 Git 仓识别、`--fix-empty-git` 安全基线检查、无 `tmux`/`herdr` 时的降级推荐（不报错）、至少 1 个伪造 CLI 被正确探测。
  - `test/installer.test.ts`：验证双语托管条目（含 `grill-me` 指令）幂等写入、`foreign` 文件保护与整洁卸载。
- **红线约束**：
  - 严禁未经用户确认自动执行 `git commit` 初始化空仓（需经总控问明并确认，或显式传参触发）；
  - 保持零运行时外部依赖（`dependencies: {}`）。

---

### WP-2：渐进式 `docs/` Markdown ↔ `.tmpa/hub.db` 双向增量同步引擎 `[已实现]`

- **前置依赖**：WP-1（与 `grill-me` 落盘结构配合）
- **目标范围**：
  - 打通 `docs/` 下可读 Markdown（项目目标/里程碑/计划任务）与 `.tmpa/hub.db` 的双向增量对齐，实现「立项首轮 4 项落盘 + 开发期 5 项动态生长」，并支持 `PlanItem` / `Task` 的有向无环图依赖（`dependsOn`）校验与调度解锁。
- **代码落点与接口变更**：
  - `src/types.ts`、`src/db/schema.ts`、`src/core/tasks.ts`（**更新**）：新增 `PlanItem.dependsOn` / `Task.dependsOn` 字段、`validatePlanDag` 环检测、`readyQueuedTasks` 与 `deps_unmet` 派单拦截。
  - `src/io/sync.ts`（**新增**）：
    - `syncPlanToRepoDocs(repo, docsDir)`：将 `Project` 目标、`Milestone`、`PlanItem`（含 `(depends: ...)`）、`NodePlan` 输出为带稳定锚点 ID（如 `[M1]`、`[P-001]`）的标准化 `docs/` Markdown，完整保留文件中用户手写非托管段落；
    - `syncRepoDocsToHub(repo, docsDir)`：增量解析仓库 `docs/` 改动并安全合入 `.tmpa/hub.db`（更新标题、优先级、完成勾选、新增条目），保留运行中任务 `Task` 历史状态与 `taskId` 绑定；
    - `seedInitialArtifacts(repo, docsDir, kickoffData)`：首轮 `grill-me` 结束后一次性写入目标、里程碑、计划任务与初始架构草图文件。
  - `src/io/import.ts` & `src/io/export.ts`（**复用增强**）：复用现有 `scanMarkdownChecklist` 与 `exportMarkdownBundle` 能力，避免重复造轮子。
  - `src/mcp/server.ts` & `src/db/repository.ts`（**更新**）：新增 `tmpa_sync` 工具，并在 `tmpa_plan_set` / 大屏计划勾选后自动触发双向同步钩子。
- **测试向量与验收标准**：
  - `test/sync.test.ts`：
    - 双向往返幂等性（DB → Markdown → DB 多次执行不产生重复 ID 或字段漂移）；
    - 用户手动编辑 Markdown 内非托管备注/章节后，再次同步完好保留；
    - 在制 `working` 任务绑定 `planItemId` 时修改标题不丢失当前流水线进度。
- **红线约束**：
  - 同步操作绝对不覆盖用户在 `docs/` 写的自定义设计段落或未托管 Markdown 文件。

---

### WP-3：无头 CLI 子进程直驱运行时（`headless`）与并发/单模型降级护栏 `[已实现]`

- **前置依赖**：无（建议在 M1 完成后紧接启动）
- **目标范围**：
  - 摆脱对 `herdr`/`tmux` 的强制前置依赖，支持跨平台（macOS / Windows / Linux）后台直驱本机已安装的任意模型 CLI，并发上限与单模型多角色隔离内建到核心调度层。
- **代码落点与接口变更**：
  - `src/types.ts`（**更新**）：
    - `RuntimeKind` 扩展为 `'headless' | 'herdr' | 'tmux' | 'mcp' | 'orca'`；
    - `Project` 增加可选运行配置 `maxConcurrentWorkers?: number`（默认 `3`）；
    - `Agent` 增加无头运行态元数据（最近进程 PID、Token 统计入口、当前工作目录）。
  - `src/runtime/headless.ts`（**新增**）：实现 `RuntimeAdapter` 接口，按 `AgentKind`（`claude`、`codex`、`deepseek`、`gemini`、`pi`、`opencode`）装配非交互执行命令、环境变量与结构化输出采集器，将进程生命周期、实时日志、估算 Token 与退出状态投递给 `HubRepository`。
  - `src/runtime/adapter.ts` & `src/runtime/agents.ts`（**更新**）：`selectRuntime` 默认回退优先级为：用户显式指定 → 若无复用器且选自动则落 `headless`；新增单模型团队角色提示词隔离生成器，并在 `RuntimeAdapter` 中预留可选 `orca`（`orca-mcp`）接入扩展点（P0.5/P1 挂载）。
  - `src/runtime/orchestrator.ts`（**更新**）：`applyTeamProposal` 强制校验并发配额（超出默认 3 个运行槽位时保持在排队气泡池等待 `@deputy` 释放槽位），支持混合队伍（部分无头、部分复用器终端、部分宿主 MCP 子智能体）。
- **测试向量与验收标准**：
  - `test/headless.test.ts`：使用可控 Node 模拟 CLI 脚本测试 `spawn`、流式输出捕获、非零退出转 `blocked`、单模型多角色独立运行互不污染上下文、以及并发上限=3 时第 4 个任务排队不越界。
- **红线约束**：
  - 子进程异常（需交互登录、凭据缺失、信任询问）必须识别并立即将面板置为 `blocked` 通知人类，严禁自动向 stdin 灌入确认字符绕过信任弹窗。

---

### WP-4：辅控 `@deputy` 混合守护进程（确定性 Watcher + 按需语义分诊） `[已实现]`

- **前置依赖**：WP-3
- **目标范围**：
  - 让目前仅存在于大屏交互层的「辅控 `@deputy`」在后端真实运转起来：常驻零 Token 确定性 Watcher 驱动队列与告警，异常时按需唤醒轻量分诊钩子。
- **代码落点与接口变更**：
  - `src/core/deputy.ts`（**新增**）：
    - `DeputyWatcher` 类（周期 tick，默认 5~10 秒或事件驱动唤醒）：
      1. **气泡排程**：基于 `readyQueuedTasks` 扫描 `queued` 且前置依赖已满足的任务，在并发配额（`<= maxConcurrentWorkers`）有空余时自动下发唤醒对应 Idle Worker，同时广播气泡发射/吸收状态；
      2. **流水线自动推进 & 结构化 Mailbox**：监听 `worker_done` / `escalation` / `question` 三态信号及开发者 `deliver` 事件，自动调度独立 `review: true` 审查者领单开始交叉审查（绝不指派给原开发者），或将阻塞/疑问转为 Decision Gate 卡片推送人类；
      3. **诚实静默巡检**：复用/联动 `derivePipeline` 静默阈值（45m `warn`、90m `bad`），推送 `stale` 事件及通知出口（桌面 / TypePoint Webhook）；
      4. **按需语义分诊出口**：当任务连续报错、`blocked` 超时或 merge 冲突时，将压缩日志上下文投递给可配置的轻量摘要生成器或总控收件队列，而非盲目空耗 Token。
  - `src/server/http.ts`（**更新**）：随服务启停管理 `DeputyWatcher` 生命周期，并通过 `/api/stream`（SSE）推送 `@deputy` 巡检状态与调度脉冲。
- **测试向量与验收标准**：
  - `test/deputy.test.ts`：
    - 确定性驱动 `queued` 在并发槽位空闲时派发至 Idle Worker，槽位满时不超发；
    - 开发者交付后自动转派不同会话的独立 `@rv`（验证禁止自审拦截生效）；
    - 模拟 45m/90m 静默精确触发黄/红警与分诊事件，且常规巡检零 LLM 调用计数。
- **红线约束**：
  - 未安装外部可用模型时，确定性 Watcher 仍可独立完成全部派单、巡检、超时告警与流水线推进。

---

### WP-5：Web 大屏双向控制闭环与空项目就绪引导态 `[已实现]`

- **前置依赖**：WP-1、WP-4
- **目标范围**：
  - 打通 Web 指挥大屏作为与宿主对话窗等价的「第二控制面」，让用户在浏览器点选发问或下指令即可真实推动项目前进（含联动内置 `grill-me`）。
- **代码落点与接口变更**：
  - `src/db/repository.ts` & `src/server/http.ts`（**更新**）：
    - 升级 `POST /api/chat`、问题页「派单/问中枢」、知识库「提问」与 `POST /api/verify`（打回附原因）：写入持久化「待总控处理指令队列（`orchestratorInbox`）」；
    - 若项目配置了无头/可注入总控运行时，即时投递并流式回写回复进聊天/问答流；若当前总控运行在宿主 IDE 对话窗，立即通过 SSE + 桌面/MCP 待办通道唤醒通知，支持宿主经 MCP 取走并提交回复。
    - 若大屏对话检测到「新需求 / 需求变更」意图，返回结构化 `grill-me` 选项交互消息，用户可在大屏内直接点选回答，推动逐题收敛。
  - `src/mcp/server.ts`（**更新**）：新增 `tmpa_inbox_pull` 与 `tmpa_inbox_reply` MCP 工具，供桌面总控与大屏双向同步问答和派单动作。
  - `web-src/components/`（**更新**）：
    - 大屏中枢对话抽屉与知识库问答区增加「排队待总控 / 思考中 / 选项追问卡」状态渲染；
    - 为 `tasks.length === 0 && planItems.length === 0` 的新项目提供清晰的「已就绪 · 等待总控需求访谈」引导面板（替代空白卡片）。
- **测试向量与验收标准**：
  - `test/http.test.ts` & Playwright 端到端验证：
    - 大屏发送聊天消息 -> 入库待办队列 -> 总控经 `tmpa_inbox_pull` / `tmpa_inbox_reply` 或无头总控回写 -> SSE 实时上屏；
    - 空项目启动大屏显示就绪引导态，零前端报错、零溢出。
- **红线约束**：
  - 严格保留现有 `/api/health`、`/api/token` 及 Host/Origin 本地安全校验机制，禁止敞开未鉴权跨域控制接口。

---

### WP-6：任务级 Git Worktree 隔离、验收自动本地合入与 `continue` 断点续接 `[已实现]`

- **前置依赖**：WP-3、WP-4、WP-5
- **目标范围**：
  - 彻底解决多 Worker 并行写代码互踩文件的核心痛点，落地标准 Git Worktree 全生命周期（`create -> isolated run -> diff review -> local --no-ff merge -> cleanup`），并在人类验收 `Pass` 时完成安全本地合入，同时支持断电/重启一键断点续接。
- **代码落点与接口变更**：
  - `src/runtime/worktree.ts`（**新增**）：
    - `createTaskWorktree(repoRoot, taskId, baseBranch)`：在 `.tmpa/worktrees/t-<id>` 创建隔离工作树与分支 `tmpa/t-<id>`（同步记录进 `Task` / `Agent.worktree`）；
    - `mergeTaskWorktree(repoRoot, taskId, targetBranch)`：在用户验收 `Pass`（或 `verifyMode: none` 且独立审查通过）时，执行安全 `--no-ff` 本地合入与临时 worktree 清理；若遇冲突，自动中止 merge 保持目标分支干净，并将任务切为 `blocked` 附冲突文件清单；
    - `inspectWorktreeStatus(repoRoot, taskId)`：供 `continue` 与 GIT 图视图读取实时未提交变更与领先提交数。
  - `src/core/tasks.ts` & `src/server/http.ts` & `src/runtime/orchestrator.ts`（**更新**）：
    - 派单时绑定独立 worktree 目录作为 Worker 执行 cwd；
    - `verify` 通过后自动触发 `mergeTaskWorktree`；
    - 增强 `continueSession`（`tmpa continue` 与大屏续接触发）：恢复因断线/重启中断的无头进程或复用器面板，并向其注入关联任务与 worktree 当前状态摘要。
- **测试向量与验收标准**：
  - `test/worktree.test.ts`（在独立临时 Git 仓库中运行真实 git worktree 测试）：
    - 并行两个任务分别修改各自文件后依次 `Pass` 验收，主开发分支完整保留两者提交且工作树干净、临时 worktree 清理完毕；
    - 故意制造同一行冲突时，`mergeTaskWorktree` 不污染目标分支并准确切换至 `blocked` 上报冲突清单；
    - 模拟进程中断后执行 `continueSession`，正确找回原 worktree 路径与未完任务。
- **红线约束**：
  - **绝对禁止在任何自动路径执行 `git push`、`git reset --hard` 或强删未合入分支**；所有远程推送必须交还人类明确决策。

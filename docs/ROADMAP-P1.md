# TypePoint Multi-Agents（`tmpa`）P1 开发路线图与任务卡（`v0.2.0` 规划）

> **输入基线**：[ROADMAP-P0.md](ROADMAP-P0.md)（`v0.1.1` P0 全量上线 + 多项目随机端口隔离）、[@ErwinWu000 *《How to Build a Multi-Agent Orchestrator from Scratch》*](https://x.com/erwinwu000/status/2127418399672463751)（基于 T3 Code 与 Orca 的跨框架四层编排工程权衡）、以及真实项目并发多开试跑反馈。  
> **P1 总目标**：在保持 `tmpa` **零运行时依赖（`"dependencies": {}`）** 与 **单文件 SQLite WAL 内核** 的前提下，补齐分布式多智能体编排最核心的四项系统工程底座——**派发栅栏（`dispatch_id`）**、**事务发件箱（Transactional Outbox）**、**Worker 点对点持久化 Mailbox 挂起唤醒**，以及 **跨模型双层会话增量交接（`ProviderThread` Delta Handoff）与 MCP 工具瘦身**。

---

## 1. 四层系统工程对照与演进依据

| 编排工程层次 | 业界典型模式与权衡 | `tmpa v0.1.1` 现状 | P1 演进目标（WP-7 ~ WP-10） |
|---|---|---|---|
| **1. 能力注入** | MCP（强 Schema 约束但每轮加载吃 Token） vs CLI + Skill（按需加载、可管道编排） | 已双轨支持，但 MCP 默认全量注册 15+ 工具描述 | **WP-10**：MCP Profile 分级（`--mcp-profile core\|full`），高频总控走精简核心工具，低频维护继续交由 CLI + Skill |
| **2. 代理间通信** | RPC 执行树（简单但总控易成中转瓶颈） vs 持久化 Mailbox 队列（Actor 异步点对点） | 已有 `mailbox_messages` 表与 `@deputy`，但多汇向总控/辅控 | **WP-9**：打通 **Worker ↔ Worker** 定向提问、槽位原地挂起、对方空闲投递、答复自动唤醒与互等死锁拦截 |
| **3. 状态与容错** | **派发前** Transactional Outbox 防崩溃僵尸任务；**派发后** Task/Dispatch 解耦 + `dispatch_id` 防超时“诈尸”覆写 | 已有状态机、Worktree 隔离与 `continue`，尚缺 Outbox 与派发栅栏 | **WP-7 + WP-8**：落库 `dispatches`（单调 `dispatch_id` 栅栏）与 `outbox_commands`（同事务入队、幂等消费），构成“至少一次投递 + 栅栏去重”闭环 |
| **4. 跨模型上下文交接** | 双层账本（`AppThread` 全量流水 + `ProviderThread` 引擎游标），切回原模型仅补传 Delta 保住 Prompt Cache | `HeadlessAdapter` 仅记单个 `sessionId`，切换模型后重头灌入全量上下文 | **WP-10**：引入 `provider_threads`（`scope_key` + `provider` + `native_session_id` + `last_synced_seq`），切模型只追加增量轮次，保住缓存与文件读取记忆 |

---

## 2. 里程碑规划与实施顺序

| 里程碑 | 包含工作包 | 阶段验收标准 |
|---|---|---|
| **M4 · 容错派发与防串台底座** | **WP-7** + **WP-8** | 任何节点崩溃/重启后无“僵尸任务”（Outbox 自动幂等补偿）；超时重派产生新 `dispatch_id`，旧 Worker 迟到上报被安全拦截记为 `stale_rejected`，绝不污染当前任务与 Worktree |
| **M5 · 异步协同与跨模型省费提效** | **WP-9** + **WP-10** | Worker 之间可通过 Mailbox 点对点发问并在等待期间释放并发槽位、收到答复后自动唤醒；同任务跨 Claude/Codex/Gemini 切换再切回时仅补传缺失 Delta，且 `core` MCP Profile 显著降低上下文 Token 开销 |

---

## 3. P1 工作包任务卡（WP-7 ~ WP-10）

### WP-7：Task 与 Dispatch 解耦 + `dispatch_id` 栅栏（Fencing Token） `[待立项]`

- **前置依赖**：`v0.1.1`（WP-3、WP-4、WP-6 已合入基线）
- **问题背景**：
  - 当 Worker A 执行 Task #5 卡死/超时，总控或 `@deputy` 将 Task #5 重新指派给 Worker B 后，若挂起的 Worker A 在数分钟后突然恢复并提交 `deliver` / `worker_done` / `error`，在缺乏派发代际隔离时可能覆盖 Worker B 的最新进度或污染状态机。
- **目标范围**：
  - 将“逻辑任务（`Task`）”与“具体执行尝试（`DispatchAttempt`）”正式解耦，为每次派发铸造全局递增的 `dispatch_id`，在状态流转与回写入口严格校验栅栏代际。
- **数据模型与接口变更（SQLite 向前兼容迁移）**：
  - `src/db/schema.ts` & `src/types.ts`：
    - 新增表 `dispatches(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, agent_name TEXT NOT NULL, generation INTEGER NOT NULL, status TEXT NOT NULL, worktree_branch TEXT, runtime_session_id TEXT, created_at REAL NOT NULL, finished_at REAL)`；
    - `tasks` 表新增 `active_dispatch_id INTEGER`（经迁移脚本安全 `ALTER TABLE` 补列）；
    - `events` 与 `mailbox_messages` 增加可选 `dispatch_id INTEGER`。
  - `src/db/repository.ts` & `src/runtime/headless.ts`：
    - `dispatch` 创建新的 `DispatchAttempt` 并刷新 `tasks.active_dispatch_id`，同时把旧活跃 dispatch 标记为 `superseded`；
    - 通过环境变量（如 `TMPA_DISPATCH_ID`）与提示词上下文将 `dispatch_id` 注入 Worker 进程 / MCP 会话；
    - `recordEvent`（`progress` / `deliver` / `blocked`）与 `postMailbox` 传入 `dispatchId` 时若不等于任务当前 `active_dispatch_id`，拒绝变更任务状态，仅记录审计日志并标记 `stale_rejected: true`。
- **测试向量与验收标准**：
  - 模拟 Worker A 持有 `dispatch_id = 1` 挂起后重派给 Worker B（`dispatch_id = 2`），随后 Worker A 迟到上报 `deliver` 与 `error`：系统安全丢弃写回、Task 状态保持 Worker B 推进结果，且不破坏 B 的 Worktree；
  - 验证旧数据库（无 `dispatches` 表与 `active_dispatch_id` 列）平滑迁移无报错。
- **红线约束**：
  - 兼容外部手动 CLI/UI 未传 `dispatchId` 的兜底交互（显式人工操作豁免，但所有后台自动派生进程必须强制携带 `dispatchId`）。

---

### WP-8：Transactional Outbox（事务发件箱）可靠派发与崩溃恢复 `[待立项]`

- **前置依赖**：WP-7（与 `dispatch_id` 栅栏配合组成“至少一次投递 + 栅栏去重”闭环）
- **问题背景**：
  - 当前“更新 `.tmpa/hub.db` 任务状态”与“实际 `spawn` 子进程或写终端面板”分成两步；若恰好在写库后、拉起子进程前进程被杀或断电，重启后会残留处于 `dispatched` 却无对应活体进程/面板的僵尸任务。
- **目标范围**：
  - 引入数据库同事务 Outbox 模式：任何需要触发后台运行时副作用的调度命令，先在 SQLite 单事务内与状态变更原子落库，再由消费循环可靠执行并标记已投递。
- **数据模型与接口变更**：
  - `src/db/schema.ts`：
    - 新增表 `outbox_commands(id INTEGER PRIMARY KEY AUTOINCREMENT, command_type TEXT NOT NULL, payload_json TEXT NOT NULL, dispatch_id INTEGER, idempotency_key TEXT UNIQUE NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_retry_at REAL NOT NULL, last_error TEXT, created_at REAL NOT NULL, dispatched_at REAL)`。
    - 命令类型收敛：`spawn_worker`、`deliver_mailbox`、`merge_worktree`、`notify_webhook`。
  - `src/db/repository.ts` & `src/core/deputy.ts`：
    - 建派发单时在同一 SQLite 事务内写入 `tasks`、`dispatches` 与 `outbox_commands`（状态 `pending`）；
    - `DeputyWatcher` 每次 tick 首先认领到期 `pending` Outbox 条目（原子更新为 `processing` 并递增 `attempts`），执行成功后标 `done`；失败按指数退避重试，超过最大重试次数后转 `dead_letter` 并推送人类 Decision Gate；
    - 服务重启（`serve` / `up` / `continue`）自动接续未完成 Outbox；因 WP-7 `dispatch_id` 与唯一 `idempotency_key` 存在，即使临界区重试也不会重复生成多个活体子任务。
- **测试向量与验收标准**：
  - 注入故障模拟“事务提交后、进程启动前服务崩溃退出”，重启 `DeputyWatcher` 后自动从 Outbox 补齐拉起子进程并推进至 `done`；
  - 验证并发两个 tick 循环抢占同一条 Outbox 记录时，仅允许一次成功执行（事务抢占互斥）；
  - 验证达到最大重试上限时干净落入 `dead_letter` 并进入 `askHuman` 队列。
- **红线约束**：
  - `merge_worktree` 命令即使经 Outbox 重试，仍严格受“仅本地 `--no-ff`、冲突即 `merge --abort` 转 `blocked`、永不 `git push`”约束保护。

---

### WP-9：Worker ↔ Worker 持久化 Mailbox 点对点挂起与自动唤醒 `[待立项]`

- **前置依赖**：WP-4、WP-7、WP-8
- **问题背景**：
  - 在多模块协同（例如固件开发询问后端 API 字段、前端询问设计接口结构）时，若所有 `question` 都必须经过 `@lead` 总控中转再重启/重新派单，会导致总控上下文迅速膨胀、往返延迟高，并白白占用并发槽位。
- **目标范围**：
  - 让每个活跃 Worker 成为持久化可寻址的 Actor：支持给指定队友发信、原地挂起并临时释放并发槽位、在接收方空闲/收尾后自动投递、并在收到回复后自动唤醒原 Worker 恢复上下文。
- **数据模型与接口变更**：
  - `src/db/schema.ts` & `src/core/tasks.ts`：
    - 扩展 `mailbox_messages` 增加 `reply_to_id INTEGER`、`thread_id TEXT`、`target_agent TEXT`、`delivery_state TEXT`（`queued | delivered | answered | expired`）；
    - 为 `Task` 或 `Agent` 增加 `waiting_reply_from` 挂起元信息（区别于异常失败的 `blocked`）。
  - `src/runtime/headless.ts` & `src/core/deputy.ts`：
    - 新增工具/CLI 语义 `tmpa mail ask --to <agent> --task <id> --text ...` 与 `tmpa mail reply --id <msgId> --text ...`；
    - 发送端提问并进入挂起后，**立即释放一个 `maxConcurrentWorkers` 执行槽位**，避免阻塞团队其他就绪任务；
    - 接收端当前若正忙，消息在 SQLite 队列等待，待其本轮退出/空闲后由 `@deputy` 通过 Outbox 自动投递并收集回复；回复落库后 `@deputy` 重新排队唤醒原提问 Worker（带原 `sessionId` 续接）。
    - **互等死锁检测**：在写入 `question` 前检查依赖图环路（如 A 等 B 且 B 等 A），命中环路时立即升级（escalate）至人类 / `@lead` 裁决。
- **测试向量与验收标准**：
  - 模拟 `@be` 写接口中途向 `@fe` 发 `question` 挂起（并发槽位从占满释放出 1 个给其他任务），`@fe` 忙完当前轮后自动收到问题并回复，`@be` 自动带原会话恢复并最终交付；
  - 故意构造 `A -> B -> A` 互等提问，验证死锁拦截器在 1 个 tick 内中止并转交 `@lead`/人类。
- **红线约束**：
  - **独立审查隔离铁律不受影响**：Developer 与独立 Reviewer（`@rv`）之间的审查流程仍强制走状态机与独立会话，不允许通过点对点问答绕过 `in_review -> pass/fail`。

---

### WP-10：双层会话账本（`AppThread` + `ProviderThread`）跨模型增量交接 & MCP 工具瘦身 `[待立项]`

- **前置依赖**：WP-3、WP-7
- **问题背景**：
  - 当同一任务流转经过多厂商模型（例如 Codex 写完初版 → Claude 做架构审查与重构建议 → 切回 Codex 应用修改）时，如果每次切换都新建空白会话重新灌入全量历史，会导致原模型的 Prompt Cache 彻底失效，且它此前通过工具读过的文件记忆全部丢失。同时，在不需要复杂编排的轮次加载完整 15+ MCP 工具 Schema 也会持续消耗系统上下文窗口。
- **目标范围**：
  1. 建立“全局统一对话账本”与“各底层引擎原生会话游标”分离的双层追踪模型，实现跨模型切回时的 **Delta 增量交接**；
  2. 提供分级 MCP 工具视图（`core` vs `full`），减少高频轮次的上下文 Token 税。
- **数据模型与接口变更**：
  - `src/db/schema.ts` & `src/db/repository.ts`：
    - 新增表 `app_thread_entries(seq INTEGER PRIMARY KEY AUTOINCREMENT, scope_key TEXT NOT NULL, actor TEXT NOT NULL, provider TEXT, dispatch_id INTEGER, content TEXT NOT NULL, created_at REAL NOT NULL)`（`scope_key` 支持 `task:<id>` 或 `project:lead`）；
    - 新增表 `provider_threads(id INTEGER PRIMARY KEY AUTOINCREMENT, scope_key TEXT NOT NULL, provider TEXT NOT NULL, role TEXT NOT NULL, native_session_id TEXT NOT NULL, last_synced_seq INTEGER NOT NULL DEFAULT 0, cache_hint_expires_at REAL, updated_at REAL NOT NULL, UNIQUE(scope_key, provider, role))`。
  - `src/runtime/headless.ts` & `src/runtime/agents.ts`：
    - 切回某一 `(scope_key, provider, role)` 时，先查 `provider_threads` 获取 `native_session_id` 与 `last_synced_seq`；
    - 仅截取 `app_thread_entries` 中 `seq > last_synced_seq` 的增量片段组装交接摘要，并复用原 `native_session_id` 续接执行（当检测到 CLI 报会话过期或超过 `cache_hint_expires_at` 时自动降级为压缩快照重建并更新游标）。
  - `src/mcp/server.ts` & `src/install/installer.ts`：
    - 支持 `tmpa mcp --profile core|full`（默认兼容 `full`，可选配 `core` 仅暴露 `doctor / status / plan_set / sync / task_add / dispatch / ask_human / inbox_pull / inbox_reply` 等核心高频工具，其余由 CLI + Skill 按需加载）。
- **测试向量与验收标准**：
  - 模拟同一任务顺序执行 `codex(turns 1-2) -> claude(turn 3) -> codex(turn 4)`：验证第 4 轮复用原 Codex `native_session_id`，注入上下文仅包含第 3 轮增量而非重复 turns 1-2；
  - 模拟底层 CLI 返回“session expired”时自动安全重建会话并刷新 `last_synced_seq`；
  - 验证 `tmpa mcp --profile core` 下 `tools/list` 返回工具数与 Schema 体积显著精简，核心工作流可端到端跑通。
- **红线约束**：
  - 各模型提供商的独立会话标识不得混用；单模型多角色隔离（WP-3）继续按 `(scope_key, provider, role)` 三元组严格分桶。

---

## 4. 推进节奏与前置条件

1. **当前阶段**：`v0.1.1` 已作为可用基线对外发布（支持零终端接管、内置 `grill-me`、DAG 同步、Headless 并发、`@deputy` 守护、双向 Web 大屏、Git Worktree 隔离合入以及多项目随机 5 位端口防冲突）。
2. **合流实操反馈**：优先在真实项目（多开项目并发、多模块分工、`headless` 长任务）中跑通 `v0.1.1`，收集真实阻塞点与交互痛点后，补充校准上述任务卡的优先级与边界条件。
3. **逐包交付（面向 `v0.2.0`）**：严格按 **WP-7 → WP-8 → WP-9 → WP-10** 顺序逐包实现、补齐单元测试与本地验证闭环，确认无误后再统一合入并发布 `v0.2.0`。

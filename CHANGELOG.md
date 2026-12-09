# 更新日志 / Changelog

本文件记录 **TypePoint Multi-Agents (`tmpa`)** 每个正式版本的升级内容与核心变更，按版本号倒序排列。

---

## [0.1.7] - 2026-12-09

### 新增与改进
- **按真实活动时间计算静默时长 & 动态同步当前任务**：
  - `RuntimePane`、`PaneSnapshot` 与 SQLite `pane_snapshots` 新增 `lastActivityAt`（`last_activity_at` 幂等列迁移），`OrcaAdapter.listPanes()` 直接透传会话真实的 `lastActivityAt ?? updatedAt`（`src/runtime/orca.ts`、`src/db/schema.ts`、`src/db/repository.ts`、`src/server/http.ts`）。
  - `derivePaneHealth` 综合实时会话活动时间、成员事件、发给该成员的派单/通知（`to === member`）及结构化转发回报计算 `quietMinutes`，并从最新派单事件同步当前活跃任务，避免卡片长期停留在旧导入任务（`src/core/derive.ts`）。
  - 修复假告警：仅对 `status === 'working'` 的执行中会话触发「无回报」告警；`idle`（`done` 待命）会话与 `queued` 排队/等前置任务不再误报静默告警，也不把排队任务误挂为待命面板的进行中任务。
- **问题页新增「✓ 关闭并通知」手动闭环**：
  - 新增 `HubRepository.closeIssueManually` 与 `POST /api/issues/close`，手动关闭问题时自动记录关闭说明、写事件流、入队 `orchestrator_inbox`（`source='issue'`），在启用通知时同步提醒目标智能体或编排者会话（`src/db/repository.ts`、`src/server/http.ts`）。
  - `IssuesView` 在未关闭问题卡片右侧新增 **`✓ 关闭并通知`** 按钮及行内确认抽屉，支持选择通知对象（总控收件箱 / 负责人 / 任意团队成员）与填写关闭说明（`web-src/components/IssuesView.tsx`、`web-src/App.tsx`、`web-src/lib/api.ts`、`web-src/styles/hud.css`）。

### 验证
- 新增 `test/activity-and-issue-close.test.ts` 覆盖真实活动时长、排队/待命防误报与手动关闭问题闭环，全量 23 suites / **135 tests** 全部通过。

---

## [0.1.6] - 2026-12-09

### 新增与重大改进

#### 1. Orca 运行底座与实时成员路由同步
- **`OrcaAdapter` 正式实现**（`src/runtime/orca.ts`）：完整接入本机 `orca` CLI（`splitPane` / `startAgent` / `sendPrompt` / `getStatus` / `listPanes` / `renamePane` / `closePane` / `notify`），支持终端型与对话型（`orca_session_id:`）代理。
- **实时成员会话与模型同步**（`src/core/memberRouting.ts`、`src/core/config.ts`）：新增可选项目配置 `memberRoutingFile` 与 `memberNameAliases`，按文件变更自动同步轮换后的会话 ID 与最新模型标签，立即清理旧会话的缺失快照；`AgentKind` 扩展支持 `antigravity` / `agy` / `grok`。
- **`observe` / `orchestrate` 双模式与 `tmpa init --attach`**：接入已有项目默认 `observe`（`autoDispatch: false`）绝不自动派单；支持一键挂载已有代码库并自动探测 Git 仓、图/原型、知识库与测试卡目录。

#### 2. 首页性能、视觉与交互全面升级
- **Halo 环形星图深度优化**：`HaloCoreCanvas` 网格分桶互斥物理、静止休眠降帧、认领动画并发排队、顶栏「动画 开/关」持久化开关，60 FPS 流畅运行；大尺寸分层任务气泡（已领/进行中按负责成员着色贴近环壁、未领排队居中外层），过滤已完成聚合球。
- **底部八格与状态语义统一**：重构底部 8 个遥测格，支持 1280–2560 响应式布局；顶栏展示当前里程碑进度；任务按负责人分组并区分「待分派」；统一色彩语义——正常运行为绿，久未回报以独立琥珀黄徽章标明「X 分钟无回报」，红色仅保留给真正 `blocked` 或异常缺失会话；统一融合 9 个导航 Tab 到首页顶栏。
- **盘活「聚焦任务 & Worktree」与「人类聚焦验收」**：Cell 3 支持智能聚焦排序、`‹ k/n ›` 切换与实时 Git Worktree 列表；Cell 4 混排验收任务、交互式现场测试卡与自动发现的确认稿。

#### 3. 中枢内原型确认闭环 & 现场测试卡
- **站内原型确认评审与深链接**：支持 `#/pages/proto/<filename>` 深链接直达、Mac/Windows 与浅/深色切换、自动识别页内 `.q` 逐题控件与就地提交；修复后台同步导致 iframe 刷新跳顶，以及服务重启后 `X-TMPA-Token` 过期自动刷新重试。
- **确认意见可靠投递与转交回显**：提交确认/退回自动写入 `orchestrator_inbox` 并广播 SSE；新增拉取与签收转交全套接口（HTTP `GET /api/prototype-reviews?undelivered=1`、`POST /api/prototype-reviews/ack`、`POST /api/inbox/pull`；CLI `tmpa prototype pull|ack`、`tmpa inbox pull|reply`；MCP `tmpa_prototype_pull`、`tmpa_prototype_ack`）；页面实时显示「待总控签收 / 总控已签收 / 已转给 @面板」。
- **交互式现场测试卡**：新增 `field_test_cards` 表与通用 Markdown 测试卡解析，支持逐步勾选、整卡判定与事件回写。

#### 4. 多源配置、报告分页、知识库图谱与通用导入
- **多源项目配置**：支持配置多个 `gitRepos`、`diagramDirs`、`prototypeDirs`（递归扫描与安全目录内软链）及 `kbRoots`；「原型」与「功能图」严格分栏，空页提供清晰的配置引导；重构 Git Graph 为多分支泳道与 `+N` 折叠提交视图。
- **报告元数据分页 & 千亿级 Token 统计**：`/api/state` 不再内嵌报告正文，`/api/reports` 支持按五类（日报/周报/月报/项目进度/事件日报）分页与按需拉正文；BigInt 精度统计支持千亿/万亿级 Token 不溢出。
- **知识库 Canvas 聚类图谱**：默认展示引用前 150 节点按类别分簇，支持搜索与点选邻居高亮。
- **通用导入格式 `ImportBundleV1` & 接入文档**：覆盖计划、里程碑、任务、问题、事件、知识库、报告、Token、页面进度、测试卡、目标与数据源（见 `docs/IMPORT-FORMAT.md`），补充中英文《已有项目接入指南》，并提供 `examples/importers/typepoint-legacy/` 独立示例转换器。
- **核心能力扩展**：并发上限提升至 32、成员名支持中文、计划编译负载均衡分配测试审查人、门禁路径可配置、计划页支持 `planItemId` 关联与配置写入项目目标。

### 验证
- 全量 23 suites / **132 tests** 全部通过（覆盖 Orca 适配器、并发/门禁/导入、报告分页、BigInt Token、原型评审与转交闭环、成员路由同步与卡片语义等）。

---

## [0.1.5] - 2026-12-03

### 新增与改进（Bug 闭环 → 自动沉淀知识库）
- **问题登记与三要素强制闭环**：
  - SQLite `issues` 表新增 `effect`、`kb_doc_id`、`task_id` 列及幂等列迁移（`src/db/schema.ts`、`src/types.ts`）。
  - Repository 新增 `upsertIssue` / `resolveIssue`：关闭问题（`resolve`）时强制校验非空 **原因（`rootCause`）+ 解决措施（`resolution`）+ 验证效果（`effect`）** 三要素；缺任一项即拒绝关闭，避免无根因无验证的草率结案（`src/db/repository.ts`）。
  - 问题解决后自动在项目内生成 `docs/kb/<ISS-ID>.md` 知识库文档，同步写入 `kb_docs` 表（`KB-<ISS-ID>`）并回链 `kbDocId`，同时记录 `[issue:resolved]` 事件到事件流。
- **MCP 工具与 CLI 扩展**：
  - MCP 新增 5 个工具：`tmpa_issue_upsert`、`tmpa_issue_resolve`、`tmpa_issue_list`、`tmpa_kb_upsert`、`tmpa_kb_list`（`src/mcp/server.ts`）。
  - CLI 新增 `tmpa issue list|add|resolve` 与 `tmpa kb list` 子命令（`src/cli.ts`）。
- **总控规则固化**：
  - 在双语指令与引导模板（`commands/tmpa.{zh,en}.md`、`plugins/universal/bootstrap.{zh,en}.md`）中写死铁律：发现 Bug / 异常必须立即登记至问题台账；解决并结案时必须补全「原因 / 解决 / 效果」三要素并自动沉淀进知识库，供后续任务检索复用。
- **Web HUD 可视化联动**：
  - `IssuesView`、`DossierDrawer` 与 `App` 支持展示根因 / 解决 / 效果三要素、`#taskId` 关联任务与可点击 `知识库 KB-ISS-xxx` 徽章，支持点击直达知识库文档抽屉，并接入 `issue` / `kb` 抽屉 SSE 实时同步（`web-src/components/IssuesView.tsx`、`DossierDrawer.tsx`、`App.tsx`）。
- **发布与文档规范**：
  - 新增 `CHANGELOG.md` 统一记录 `v0.1.0` ~ `v0.1.5` 全量版本变更历史，并纳入 npm 包分发文件列表（`package.json`）。

### 验证
- `test/issues-kb.test.ts` 端到端覆盖 Repository / MCP / CLI 问题闭环与知识库生成流程（18 suites / 65 tests 全部通过）+ Playwright 页面与抽屉联动实测。

---

## [0.1.4] - 2026-12-02 (`472a061`)

### 新增与改进（6-Gate 计划编译器 & 实时 WAL 同步）
- **6-Gate 0→1 启动门禁与计划编译器（`tmpa_plan_compile` / `tmpa plan compile`）**：
  - 在总控启动链强制执行 6 道门禁：`Doctor/Init → PRD（docs/PRD.md 或 docs/REQUIREMENTS.md）→ 系统架构 → V1 功能清单 → 子代理分工排班 → 确定性计划任务编译`。
  - 根据功能清单与负责人按里程碑编译 `Design → Dev (+ Review 门禁) → Milestone Test` 任务 DAG，支持增量幂等更新尚未开始的 `queued` 任务（`src/core/plan-compiler.ts`）。
- **WAL 实时 SSE 同步与多视图联动**：
  - HTTP/SSE 服务引入 SQLite `PRAGMA data_version` 轮询（约 1s 级推送），确保外部 MCP / CLI 写入无需重启或手动刷新即可实时推送到浏览器大屏（`src/server/http.ts`）。
  - 计划视图升级为实时 `Milestone → Feature → Task DAG → @agent` 状态树，统一功能矩阵（`deriveFeatureMatrix`）、团队名册与右侧档案抽屉的实时联动。
- **真实项目（`5240-camera`）压测修复的 5 项稳定性与统计问题**：
  1. 修复 `parseCliTokenUsage` 正则词边界问题，避免将 `cache_read_input_tokens` 误匹配进 `input_tokens`，并在 `tmpa_status` 暴露实时 `tokenUsage` 汇总；
  2. 修复增量 `compilePlanToTasks` 覆盖已有任务负责人标签的问题；
  3. 修复 `derivePaneHealth` 的 `lastTs` 计算与虚假残留 `worktree` 误报；
  4. 收紧 `verifyAndMergeTask` 仅对 `kind === 'verify' && task.step === 'verify'` 生效；
  5. 修复 `[rv]` 审查派单路由与单审查者 `accept` 死锁问题。

---

## [0.1.3] - 2026-12-02 (`2805b78`)

### 新增与改进（音乐节拍运镜、机械环滚动与全景同步）
- **音乐节拍联动导播运镜 + 机械环真实滚动**：
  - `soundFx.ts` 接入 Web Audio API `AnalyserNode`（`fftSize = 256`）实时分析 BGM 低音 / 中高频与鼓点 `beatPulse`（静音或未解锁时由内置 112 BPM 律动包络兜底）。
  - `HaloCoreCanvas.ts` 实现 `WIDE → RING_HERO → ORCH_CORE → JET_CARDS` 4 镜位大幅度平滑推拉摇移（缩放跨度约 `0.94×–1.48×`），统一全画布与点击命中为 `1.0×` 相机矩阵，左上角显示机位标尺与 5 段实时频谱条（悬停 / 滚轮 / 拖拽立即让位回正）。
  - 机械光环与外侧悬浮卡片巡航滚动速度提升至 `0.20–0.50` 槽/秒（随音乐低音加速）。
- **修复服务重启后 Headless 面板全变「未知」的问题**：
  - `HeadlessAdapter.hydrateFromTeam` 在服务启动与 watchdog 巡检时按持久化名册自动恢复 `hl-1..hl-N` 内存槽位，不再误判 `Pane hl-x missing`。
- **统一并发槽位、全景工位与实时 Token 统计**：
  - `derivePaneHealth` 精确识别处于 `in_review` 的独立审查者与 `working`/`dispatched` 的无头开发者，顶部并发槽位与面板状态严格对齐；
  - 新增 `deriveLiveTokenUsage` 汇总 `team.agents[].estimatedTokens` 及自动响应增量，在顶部与成员卡片实时显示 `TOK` 消耗；
  - 面板全景 7 个流程工位均支持点击展开任务详情与依赖阻塞（`等 #id`），成员卡片内直接展示排队数与当前阶段。

---

## [0.1.2] - 2026-12-02 (`4b15774`)

### 新增与改进（Web 自动响应、定向派单与 HUD 修复）
- **Web 中控自动响应开关（免切回宿主窗口）**：
  - 当总控运行在 Antigravity / Claude Code 等无终端 `pane` 的 MCP 宿主模式时，中控对话框默认开启 `⚡ 自动响应`（可切换 `📥 仅留言` + 一键复制提醒），发送消息后由后台自动调用本机可用 CLI（`claude` / `codex` / `gemini` / `pi` / `opencode` / `deepseek`）带上下文处理并实时回流大屏。
- **星图视觉与光效完整修复**：
  - 任务气泡颜色与接单 Agent 对齐；机械光环加宽（`bandThick` 最高 `340px`）；实现真实平滑自动运镜与 `screenToWorld` 反向精确命中；5 项光效参数全部生效并持久化至 `localStorage`。
- **人类聚焦验收详情档案**：
  - 主屏「人类聚焦验收」新增摘要预览与 `详情 ▸` 入口，点击直达完整验收抽屉（完整标题、摘要、验收标准、Worktree 分支、涉及文件及底部固定 `通过 / 打回 / 跳过` 操作栏）。
- **并发统计、定向派单与后台防误杀加固**：
  - `HeadlessAdapter` 拉起子进程自动推进 `start`，面板全景修正为 `排队中`（`queued`）与 `开发中`（`working + dispatched`）；
  - `DeputyWatcher` 识别任务标题中的 `[agent]` / `@agent` 标签实现定向派单；
  - `tmpa up` / `tmpa serve` 自动补全常用工具链 `PATH`，`detectInteractiveBlock` 跳过第三方可选 MCP 登录提示以防误杀正常 Worker。

---

## [0.1.1] - 2026-12-02 (`532c579`)

### 修复（多项目并发隔离）
- **随机 5 位端口与根路径健康校验**：
  - 放弃固定端口默认值，改为为每个项目动态分配不冲突的随机 5 位端口并附带碰撞回退；
  - 客户端与服务启动前增加根路径（`root`）健康校验，彻底避免多项目同时启动时 Web HUD 串台或端口冲突。

---

## [0.1.0] - 2026-12-02 (`a912430`)

### 首次发布（P0 Multi-Agent Mission Control, WP-1 ~ WP-6）
- 零外部运行时依赖（`"dependencies": {}`），基于 Node.js `>=22.13.0` 内置 `node:sqlite`（WAL 模式）构建。
- **核心编排引擎与状态机**：实现 Task DAG（`queued → dispatched → working → in_review → human_gate → verified → merged`）、依赖阻塞检测、Git Worktree 隔离调度、事件总线与 Deputy Watcher 自动接单。
- **多接入面支持**：提供 MCP Server（stdio）、CLI（`tmpa` / `tpma`）、Headless / herdr / tmux 运行时适配器，以及跨平台指令模板安装器（`tmpa install`）。
- **Web HUD 使命控制大屏**：基于 Preact + Vite + HTML5 Canvas（`HaloCoreCanvas`），提供全息星图、团队面板、功能矩阵、计划 DAG、TD 树、问题台账、知识库、图表中心、Git 图谱与事件回放条。

# TypePoint Multi-Agents（`tmpa`）通用零终端启动指令（中文）

直接复制下面这段话，发给你当前打开的任意 AI Agent（Claude Code、Antigravity、Codex、WorkBuddy 等）对话框即可，无需你自己开终端或手写配置文件：

---

请用你的工具帮我在当前项目接入并启动 **TypePoint Multi-Agents (`tmpa`)**，全程由你自动执行，不要让我去手动敲终端安装或写配置：

1. **环境体检**：运行 `npx -y github:Mecil9/typepoint-tmpa doctor --json --lang zh`（若已全局安装可直接用 `tmpa`）。如当前目录尚非 Git 仓库或缺少初始提交，先向我确认再执行空基线提交；没有 `herdr`/`tmux` 默认走零依赖 `headless`。
2. **安装托管能力**：运行 `npx -y github:Mecil9/typepoint-tmpa install --lang zh --mcp` 安装 `tmpa` 六步强制流程手册、MCP 配置与内置 `grill-me` 需求访谈技能。
3. **初始化并拉起大屏**：如未建库，先扫描现有文档与代码，再初始化（默认 `headless`，并发上限 `3`）并 `up` 拉起 Web 指挥大屏贴出地址。
4. **严格按六步门禁推进（禁止跳步）**：
   - 先自动启动 `grill-me`（一次只问 1 题 + `(Recommended)`）梳理需求；
   - 收敛后产出 **`docs/PRD.md`（PRD）+ `docs/ARCHITECTURE.md`（系统架构图）+ V1 功能点清单（`tmpa_plan_set`）** 给我确认；
   - 我确认功能点后，排出**功能点 → 专职子代理分工表**（含独立审查与测试）并用 `tmpa_team_apply` 建队；
   - 建队后调用 `tmpa_plan_compile` 把各里程碑功能点编译为 **设计 → 开发 → 评审 → 里程碑测试** DAG 计划任务预览给我确认并正式落库，再让各子代理按依赖顺序和节奏认领执行。
5. **Bug 与知识库闭环（必记必沉淀）**：
   - 开发或测试中遇到任何 Bug/问题，立刻调用 `tmpa_issue_upsert` 记入问题面板；
   - 修复完成后，必须调用 `tmpa_issue_resolve` 写清 **根本原因（`rootCause`）、解决方案（`resolution`）、验证效果（`effect`）**，由系统自动生成 `docs/kb/<ISS-ID>.md` 并沉淀进**知识库**；排障前优先检索 `tmpa_kb_list`。

# TypePoint Multi-Agents（`tmpa`）通用零终端启动指令（中文）

直接复制下面这段话，发给你当前打开的任意 AI Agent（Claude Code、Antigravity、Codex、WorkBuddy 等）对话框即可，无需你自己开终端或手写配置文件：

---

请用你的工具帮我在当前项目接入并启动 **TypePoint Multi-Agents (`tmpa`)**，全程由你自动执行，不要让我去手动敲终端安装或写配置：

1. 先检查环境：运行 `npx -y github:Mecil9/typepoint-tmpa doctor --json --lang zh`（若本机已安装 `tmpa` 可直接用 `tmpa`；已发布 npm 后也可用 `npx -y typepoint-tmpa`）。如果显示当前目录还不是 Git 仓库或缺少初始提交，请先向我确认是否由你执行基线空提交；如果电脑里没有 `herdr`/`tmux`，没关系，默认走零依赖 `headless` 模式即可。
2. 安装内置能力：运行 `npx -y github:Mecil9/typepoint-tmpa install --lang zh --mcp` 安装 `tmpa` 总控指令、MCP 配置以及内置自动触发的 `grill-me` 需求访谈技能。
3. 初始化与拉起大屏：如当前目录尚未建库，先快速扫描仓库文档和代码现状，然后执行初始化（默认 `headless` 并发上限 `3`）并运行 `up` 后台拉起服务，给我打开/贴出 Web 指挥大屏地址。
4. 自动进入需求访谈：大屏拉起后，立即自动启动内置的 `grill-me` 流程（每次只问 1 个问题并给出推荐选项），一步步帮我把项目的目标、里程碑、开发计划（含任务依赖 DAG）和团队分工梳理清楚后写入 `docs/` 与 `.tmpa/hub.db` 再开工。

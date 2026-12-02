import type { Language } from '../../src/types.js';
import type { DashboardPayload } from './demoClient.js';

const STR_ZH: Record<string, string> = {
  'TypePoint Mission Demo': 'TypePoint 指挥台演示',
  'TypePoint Multi-Agents Demo': 'TypePoint 多智能体演示',
  'Ship TypePoint Multi-Agents v0.1 with Sci-Fi HUD & Cross-Agent Review':
    '发布 TypePoint Multi-Agents v0.1：科幻 HUD 大屏与跨模型协作评审',
  'Orchestrate Claude, Codex, DeepSeek & Gemini via MCP + tmux/herdr':
    '通过 MCP + tmux/herdr 编排 Claude、Codex、DeepSeek 与 Gemini',

  // Milestones & Groups
  'M1 · Core SQLite & MCP': 'M1 · SQLite 核心与 MCP',
  'M2 · Runtime & Adapters': 'M2 · 运行时与适配器',
  'M2 · Runtime & Plugins': 'M2 · 运行时与插件',
  'M3 · Halo HUD & Launch': 'M3 · 光环 HUD 与发布',
  Orchestration: '总控编排线',
  'Core Platform': '核心底座线',
  'Web & HUD': '前端与光学 HUD',
  'Runtime & CLI': '运行时与双端线',
  'QA & Review': '独立审查线',

  // Plan items & Tasks
  'SQLite WAL repository & state machine': 'SQLite WAL 数据仓库与状态机',
  'SQLite WAL state machine': 'SQLite WAL 状态机',
  'Zero-dependency MCP stdio server': '零依赖 MCP stdio 服务端',
  'Zero-dep MCP JSON-RPC Server': '零依赖 MCP JSON-RPC 服务端',
  'herdr + tmux runtime adapters': 'herdr + tmux 运行时适配器',
  'tmux & herdr runtime adapters': 'tmux 与 herdr 运行时适配器',
  'Desktop orchestrator plugins (Antigravity/Claude/Codex)':
    '桌面总控插件（Antigravity / Claude / Codex）',
  'HaloCoreCanvas 60fps light-ring engine': 'HaloCoreCanvas 60fps 光学光环引擎',
  'HaloCoreCanvas 60fps light ring': 'HaloCoreCanvas 60fps 光学光环',
  'Human Focus Queue & TypePoint webhook': '人工验收队列与 TypePoint 硬件推送',
  'Time-Travel Replay & TV fullscreen mode': '时间线回放与大屏全屏模式',
  'ImportBundle v1 for legacy repositories': '历史仓库 ImportBundle v1 迁移',

  // Team roles & deliverables
  Orchestrator: '主控编排官',
  'Orchestrator (Desktop)': '桌面端主控编排官',
  'Deputy Coordinator': '辅助总控协调官',
  'Frontend & Canvas': '前端与光环画布',
  'Core & MCP Engine': '核心层与 MCP 引擎',
  'Core & MCP': '核心层与 MCP',
  'Runtime & Windows Sync': '运行时与多端对齐',
  'Independent Reviewer': '独立评审官',
  Reviewer: '独立评审官',
  'Design & Docs': '设计与文档',
  'Docs & UX': '文档与交互体验',
  'Dispatch, rulings, final sign-off': '派单调度、裁定与终审放行',
  'Plan sync & triage queue': '节点对齐同步与问题分诊',
  'SQLite WAL store & MCP stdio server': 'SQLite WAL 引擎与 MCP 服务端',
  'Optical Halo HUD & 9 views': '6 层光学光环与 9 大中枢板块',
  'tmux/herdr adapters & cross-target parity': 'tmux/herdr 适配器与跨端对齐',
  'Diff audits & regression checks': '变更差分初审与回归测试',
  'EN/ZH docs & architecture diagrams': '双语文档与架构可视化图谱',

  // NodePlan
  'Node N3 in progress: macOS target verified on v0.9-rc2; Windows parity & HUD alignment check open.':
    '节点 3 进行中：macOS 目标已验证 v0.9-rc2；Windows 双端对齐与 HUD 校验待收口。',
  'Finish Windows SSE reconnect fix (ISS-101) -> independent review -> run N4 full 9-tab smoke suite.':
    '完成 Windows SSE 断连重连修复 (ISS-101) → 独立评审 → 执行 N4 全量 9 板块冒烟测试。',
  'macOS: v0.9-rc2 Verified | Windows: v0.9-rc1 Parity 2 items pending':
    'macOS：v0.9-rc2 已验证　｜　Windows：v0.9-rc1 双端对齐还差 2 项待测',
  'Node 1 · Foundation': '节点一 · 底座基石',
  'SQLite WAL & Event Log': 'SQLite WAL 与事件账本',
  'Node 2 · Adapters': '节点二 · 运行时接入',
  'herdr, tmux & Plugins': 'herdr / tmux 与桌面插件',
  'Node 3 · Optical HUD': '节点三 · 光学大屏',
  '9-Tab Mission Control': '9 大板块作战指挥舱',
  'Node 4 · Launch Gate': '节点四 · 发布门禁',
  'Release & Migration': '开源发布与历史迁移',
  'Core Services': '核心业务层',
  'Platform Adapters': '平台适配层',
  'Shared · UI Layer': '共用 · 界面层',
  'Release Prep': '发布准备层',

  // NodePlan rows & testHints
  'SQLite WAL concurrent reader/writer & transactional verify queue':
    'SQLite WAL 并发读写隔离与事务型人工验收队列',
  'JSON-RPC 2.0 MCP stdio server (11 tools, zero external deps)':
    'JSON-RPC 2.0 MCP stdio 服务端（11 个标准工具，零外部依赖）',
  'tmux & herdr adapter parity (safe ownership on teardown)':
    'tmux 与 herdr 适配器对齐（注销面板不误杀用户自有窗口）',
  'Desktop orchestrator MCP auto-merger with .bak backup safety':
    '桌面总控 MCP 自动合并安装器（自动备份 .bak）',
  '6-layer additive HaloCoreCanvas + 3 theme presets & H toggle':
    '6 层加法光学 HaloCoreCanvas + 3 套光谱预设与 H 隐藏热键',
  'Lead/Deputy active controller switcher + screenshot paste chat':
    '总控 / 辅控实时切换开关 + ⌘V 截图粘贴对话',
  'Knowledge citation graph + token consumption usage analytics':
    '知识引用图谱 + 全量 Token 消耗分桶统计',
  'ImportBundle v1 dry-run migration + privacy audit clean scan':
    'ImportBundle v1 干跑无损迁移 + 隐私合规扫描门禁',

  // Issues
  'SSE reconnect occasionally drops partial paneHealth snapshot on cold wake':
    '冷启动唤醒后 SSE 断线重连偶发丢失部分 paneHealth 快照字段',
  'Orbiting agent cards overlap top reticle label below 1280px width':
    '窗口宽度低于 1280px 时环绕面板卡片与顶部刻度标签轻微重叠',
  'Windows terminal PTY idle prompt detection skips localized banner':
    'Windows 终端 PTY 空闲提示检测漏识本地化横幅',
  'Diagram iframe needs explicit download sandbox flag for PNG export':
    '架构图沙箱 iframe 需显式放行 allow-downloads 以支持导出 PNG',
  'MCP installer overwrote unrelated servers key when config had trailing comma':
    '配置文件存在尾部逗号时 MCP 安装器覆盖了无关配置键',
  'Language toggle state lost when demo page reloaded after SSE reconnect':
    '刷新演示页面后中英文切换偏好未持久化',
  'S1 Risk': 'S1 风险',
  Runtime: '运行时',
  'UX & Docs': '体验与文档',

  // KB Docs
  'System Architecture & SQLite WAL Data Flow': '系统总体架构与 SQLite WAL 数据流规范',
  'MCP JSON-RPC 2.0 Framing & Tool Contracts': 'MCP JSON-RPC 2.0 帧协议与 11 工具契约',
  'Delivery Review Loop & Independent Reviewer Gate': '交付-初审-终审-验收状态机闭环规范',
  'HaloCoreCanvas 6-Layer Optical Rendering Notes': 'HaloCoreCanvas 6 层光学渲染引擎笔记',
  'RCA: Partial SSE State Overwriting Pane Health': '根因分析：SSE 局部广播覆盖面板健康状态',
  'Cross-Target Verification Matrix (macOS & Windows)': '跨平台双端对齐验证矩阵（macOS / Windows）',
  'Runtime Ownership Safety Audit (tmux & herdr)': '运行时面板归属权防误杀安全审计报告',
  'ImportBundle v1 Schema & Idempotency Guide': 'ImportBundle v1 导入规范与幂等迁移指南',

  // Reports
  'Daily Mission Digest': '研发日常态势日报',
  'Weekly Engineering Velocity': '每周工程吞吐周报',
  'Overall Release Progress': '版本发布整体进度评估',
  'Event Stream Audit': '事件流每日审计摘要',

  // Page Progress
  'Step 1 · Core Command Center': '第 1 步 · 核心指挥中枢',
  'Step 2 · Planning & Quality Gates': '第 2 步 · 规划对齐与质量门',
  'Step 3 · Knowledge, Telemetry & Git': '第 3 步 · 知识图谱、遥测与 Git',
  'Hub · Optical Halo & Roster Wall': '中枢 · 光学星图与面板全景',
  'Command Chat (Lead/Deputy + Images)': '中枢对话（主/辅控切换 + 图片上传）',
  'Node Plan & Multi-Target Alignment': '节点计划与多端功能对齐板',
  'Issues & Root-Cause Dossier': '问题追踪与根因档案抽屉',
  'Knowledge Graph & Token Reports': '知识图谱与 Token 用量报表',
  'Diagrams Iframe & Git Topology': '架构图沙箱预览与 Git 拓扑',

  // Verify Queue & Events
  'Task #2: Zero-dependency MCP stdio server': '任务 #2：零依赖 MCP stdio 服务端',
  'Task #2: Zero-dep MCP JSON-RPC Server': '任务 #2：零依赖 MCP JSON-RPC 服务端',
  'Task #3: HaloCoreCanvas 60fps light-ring engine': '任务 #3：HaloCoreCanvas 60fps 光学光环引擎',
  'All 11 MCP tools passed stdio framing & SQLite concurrency tests.':
    '全部 11 个 MCP 工具已通过 stdio 帧协议与 SQLite 并发测试。',
  'Passes JSON-RPC initialize and tools/call': '通过 JSON-RPC initialize 与 tools/call 测试',
  '11 tools verified over stdio': '11 个 MCP 工具已通过 stdio 验证',
  'Enable TypePoint Hardware Webhook?': '是否启用 TypePoint 硬件振动推送？',
  'Route high-urgency verify & blocked alerts to local TypePoint App (127.0.0.1) for ring haptic buzz.':
    '将高优验收与阻塞告警路由至本机 TypePoint App (127.0.0.1)，触发指环触觉震动提醒。',
  'Enable TypePoint Hardware Webhook?: Route high-urgency verify & blocked alerts to local TypePoint App (127.0.0.1) for ring haptic buzz.':
    '是否启用 TypePoint 硬件振动推送？将高优验收与阻塞告警路由至本机 TypePoint App (127.0.0.1)，触发指环触觉震动提醒。',
  'Build SQLite repository': '构建 SQLite 数据仓库',
  'Started schema and WAL transactions': '已启动 Schema 与 WAL 事务编写',
  'All 11 DB tests green': '11 项数据库测试全部通过',
  'Completed SQLite repository': '已完成 SQLite 数据仓库',
  'begin review': '开始独立评审',
  'pass: WAL concurrency verified': '通过：WAL 并发读写验证完成',
  'Accepted M1 core': '已验收 M1 核心模块',
  'Verified clean': '核验无误通过',
  'Implement MCP JSON-RPC 2.0 server': '实现 MCP JSON-RPC 2.0 服务端',
  'Build MCP server': '构建 MCP 服务端',
  'Writing MCP transport': '正在编写 MCP 传输层',
  '11 MCP tools ready': '11 个 MCP 工具已就绪',
  'pass: framing tests green': '通过：帧协议测试全绿',
  'pass: MCP stdio tests green': '通过：MCP stdio 测试全绿',
  'Ready for human sign-off': '已就绪，等待人工最终签收',
  'Awaiting human verify': '等待人类验收确认',
  'Build original Canvas 2D Halo engine': '研发原创 Canvas 2D 光学光环引擎',
  'Implement runtime adapters': '实现运行时适配器',
  'Rendering sector arcs and pulse beams': '正在渲染扇区光弧与脉冲光束',
  '60fps ring + hidden-tab pause ready': '60fps 光环与后台标签自动休眠就绪',
  'pass: canvas 60fps & zero-leak verified': '通过：画布 60fps 帧率与零内存泄漏已核验',
  'Halo canvas ready for human inspection': '光环画布已就绪，请人工审阅视觉效果',
  'Draft EN/ZH docs & onboarding UX': '撰写双语文档与引导交互体验',
  'Write bilingual docs': '撰写双语文档',
  'Writing architecture diagrams': '正在绘制系统架构图',
  'Build dry-run import preview': '实现干跑导入预览功能',
  'Implementing ImportBundle validator': '正在实现 ImportBundle 校验器',
  'Docs & walkthrough ready': '文档与引导教程已就绪',
  'Demo mission control live. Watch the Halo ring animate dispatches, reviews, and verify queue!':
    '指挥大屏演示已上线！可观察中央光环脉冲派单、跨模型评审与右侧验收队列。',
  'Static interactive demo mode active. Click Pass/Reject on the Human Focus Queue to test transitions!':
    '静态交互演示已启动，点击右侧验收队列中的“通过/打回”可体验状态流转！',
};

function trText(text: string | null | undefined): string {
  if (!text) return text ?? '';
  if (STR_ZH[text]) return STR_ZH[text];

  if (text.startsWith('Ready for human sign-off')) {
    return text
      .replace('Ready for human sign-off', '已就绪，等待人工最终签收')
      .replace('Criteria:', '· 验收标准：')
      .replace('Passes JSON-RPC initialize and tools/call', '通过 JSON-RPC initialize 与 tools/call 测试');
  }
  if (text.startsWith('Halo canvas ready for human inspection')) {
    return text.replace('Halo canvas ready for human inspection', '光环画布已就绪，请人工审阅视觉效果');
  }
  const hb = text.match(/^Heartbeat check #(\d+)$/);
  if (hb) {
    return `面板心跳巡检 #${hb[1]}`;
  }
  const taskPrefix = text.match(/^Task #(\d+): (.+)$/);
  if (taskPrefix) {
    return `任务 #${taskPrefix[1]}：${STR_ZH[taskPrefix[2]] ?? taskPrefix[2]}`;
  }
  return text;
}

export function localizeDemoPayload(payload: DashboardPayload, lang: Language): DashboardPayload {
  if (!payload.demo || lang !== 'zh') {
    return payload;
  }

  return {
    ...payload,
    project: {
      ...payload.project,
      name: trText(payload.project.name),
    },
    plan: {
      ...payload.plan,
      goal: trText(payload.plan.goal),
      milestones: payload.plan.milestones.map((m) => ({
        ...m,
        title: trText(m.title),
      })),
      items: payload.plan.items.map((item) => ({
        ...item,
        title: trText(item.title),
      })),
    },
    team: payload.team.orchestrator
      ? {
          orchestrator: {
            ...payload.team.orchestrator,
            role: trText(payload.team.orchestrator.role),
            groupName: payload.team.orchestrator.groupName ? trText(payload.team.orchestrator.groupName) : undefined,
            deliverable: payload.team.orchestrator.deliverable ? trText(payload.team.orchestrator.deliverable) : undefined,
          },
          agents: payload.team.agents.map((a) => ({
            ...a,
            role: trText(a.role),
            groupName: a.groupName ? trText(a.groupName) : undefined,
            deliverable: a.deliverable ? trText(a.deliverable) : undefined,
          })),
        }
      : { orchestrator: null, agents: [] },
    tasks: {
      ...payload.tasks,
      tasks: payload.tasks.tasks.map((t) => ({
        ...t,
        title: trText(t.title),
        acceptanceCriteria: t.acceptanceCriteria ? trText(t.acceptanceCriteria) : null,
      })),
    },
    verifyQueue: payload.verifyQueue.map((v) => ({
      ...v,
      title: trText(v.title),
      summary: trText(v.summary),
    })),
    paneHealth: payload.paneHealth.map((p) => ({
      ...p,
      role: trText(p.role),
      currentTaskTitle: p.currentTaskTitle ? trText(p.currentTaskTitle) : null,
      groupName: p.groupName ? trText(p.groupName) : undefined,
      deliverable: p.deliverable ? trText(p.deliverable) : undefined,
    })),
    matrix: {
      ...payload.matrix,
      milestones: payload.matrix.milestones.map((m) => ({
        ...m,
        title: trText(m.title),
      })),
    },
    nodePlan: payload.nodePlan
      ? {
          ...payload.nodePlan,
          now: trText(payload.nodePlan.now),
          next: trText(payload.nodePlan.next),
          band: trText(payload.nodePlan.band),
          nodes: payload.nodePlan.nodes.map((n) => ({
            ...n,
            name: trText(n.name),
            subtitle: trText(n.subtitle),
            sectors: n.sectors.map((s) => ({
              name: trText(s.name),
              rows: s.rows.map((r) => ({
                ...r,
                sector: trText(r.sector),
                title: trText(r.title),
              })),
            })),
          })),
        }
      : payload.nodePlan,
    issues: payload.issues?.map((iss) => ({
      ...iss,
      title: trText(iss.title),
      group: trText(iss.group),
    })),
    kbDocs: payload.kbDocs?.map((doc) => ({
      ...doc,
      title: trText(doc.title),
    })),
    reports: payload.reports?.map((rep) => ({
      ...rep,
      title: trText(rep.title),
    })),
    pageProgress: payload.pageProgress?.map((pg) => ({
      ...pg,
      stepName: trText(pg.stepName),
      name: trText(pg.name),
    })),
    events: payload.events.map((e) => ({
      ...e,
      text: trText(e.text),
    })),
    chat: payload.chat.map((c) => ({
      ...c,
      text: trText(c.text),
    })),
  };
}

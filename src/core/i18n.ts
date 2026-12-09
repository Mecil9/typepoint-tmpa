import type { EventKind, Language } from '../types.js';

const MESSAGES = {
  en: {
    'kind.dispatch': 'dispatched',
    'kind.start': 'started',
    'kind.progress': 'progress',
    'kind.deliver': 'delivered',
    'kind.review': 'reviewed',
    'kind.accept': 'accepted',
    'kind.verify_pass': 'verified pass',
    'kind.verify_reject': 'rejected verify',
    'kind.blocked': 'blocked',
    'kind.unblock': 'unblocked',
    'kind.done': 'done',
    'kind.you': 'requested human input',
    'kind.note': 'noted',
    'kind.ruling': 'ruled',
    'kind.chat': 'messaged',
    'wake.summary': 'TPMA update ({count}): {items}',
    'wake.suffix': ' — run `tmpa status`',
    'wake.truncated': '… — run `tmpa status`',
    'event.autoDone': 'Auto-completed (verifyMode=none)',
    'install.skillDescription': 'TypePoint Multi-Agents (tmpa) orchestrator control plane for coding agents.',
    'rule.busy': 'Target agent already has an active task',
    'rule.bad_step': 'Invalid task transition for current step or actor',
    'rule.needs_review': 'Task must pass independent review before acceptance',
    'rule.deps_unmet': 'Upstream task dependencies are not yet done',
    'rule.unknown_task': 'Task ID not found',
    'rule.unknown_agent': 'Agent is not a member of the active team',
    'err.badData': 'Invalid data in {file}',
  },
  zh: {
    'kind.dispatch': '已派单',
    'kind.start': '已开工',
    'kind.progress': '进度',
    'kind.deliver': '已交付',
    'kind.review': '初审',
    'kind.accept': '已终审',
    'kind.verify_pass': '人工验收通过',
    'kind.verify_reject': '人工验收退回',
    'kind.blocked': '阻塞',
    'kind.unblock': '已解除阻塞',
    'kind.done': '已完成',
    'kind.you': '等你拍板',
    'kind.note': '备注',
    'kind.ruling': '裁定',
    'kind.chat': '发来消息',
    'wake.summary': 'TPMA 更新（{count} 条）：{items}',
    'wake.suffix': ' —— 请运行 `tmpa status`',
    'wake.truncated': '… —— 请运行 `tmpa status`',
    'event.autoDone': '自动完成（verifyMode=none）',
    'install.skillDescription': 'TypePoint Multi-Agents（tmpa）多智能体工程指挥中枢。',
    'rule.busy': '目标智能体已有在办任务',
    'rule.bad_step': '当前任务阶段或角色不允许此操作',
    'rule.needs_review': '存在独立审查角色时，须先通过初审才能终审',
    'rule.deps_unmet': '前置依赖任务尚未完成，暂不可派发',
    'rule.unknown_task': '未找到任务编号',
    'rule.unknown_agent': '该成员不在当前团队名册中',
    'err.badData': '数据格式无效：{file}',
  },
} as const;

export type MessageKey = keyof typeof MESSAGES.en;
export type Variables = Record<string, string | number>;

export function normalizeLanguage(input: unknown): Language {
  return input === 'zh' ? 'zh' : 'en';
}

export function t(key: MessageKey, vars: Variables = {}, lang: Language = 'en'): string {
  const table = MESSAGES[lang] ?? MESSAGES.en;
  let template: string = table[key] ?? MESSAGES.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    template = template.replaceAll(`{${k}}`, String(v));
  }
  return template;
}

export function kindLabel(kind: EventKind, lang: Language = 'en'): string {
  return t(`kind.${kind}` as MessageKey, {}, lang);
}

import type { GrillQuestionCard, Language } from '../types.js';

const SKIP_GRILL_PATTERN = /--skip-grill|跳过访谈|直接改|skip grill/i;

const CHANGE_INTENT_PATTERN =
  /改需求|变更需求|需求变更|调整需求|修改范围|改成|重构范围|change requirement|update scope|modify spec|change scope|pivot/i;

const NEW_INTENT_PATTERN =
  /新需求|新增功能|我要做一个|想要实现|开发一个|帮我做|立项|add feature|new requirement|build a\b|create a\b|implement a\b/i;

export function detectGrillIntent(
  text: string,
  options: { hasExistingPlan: boolean; lang?: Language },
): GrillQuestionCard | null {
  const clean = text.trim();
  if (!clean || SKIP_GRILL_PATTERN.test(clean)) return null;

  const isZh = options.lang === 'zh';
  if (CHANGE_INTENT_PATTERN.test(clean) || (options.hasExistingPlan && /改动|新增模块|adjust plan|re-scope/i.test(clean))) {
    if (isZh) {
      const opt1 = '暂停受影响在制任务，先做差异评估与文档对齐 (推荐)';
      return {
        mode: 'requirement_change',
        question: '检测到需求变更意图：如何处理当前已规划/在制任务与既有里程碑？',
        options: [
          opt1,
          '保留当前在制任务继续收尾，将本次变更追加为新里程碑项',
          '作废受影响未完成任务并按新范围重建计划（附 --skip-grill 可跳过）',
        ],
        recommended: opt1,
      };
    }
    const opt1 = 'Pause impacted active tasks and run delta scope + docs alignment first (Recommended)';
    return {
      mode: 'requirement_change',
      question: 'Requirement change detected: how should we handle impacted in-flight tasks and milestones?',
      options: [
        opt1,
        'Let active tasks finish and append this change as a new milestone item',
        'Supersede impacted queued tasks and re-plan from updated scope (use --skip-grill to bypass)',
      ],
      recommended: opt1,
    };
  }

  if (NEW_INTENT_PATTERN.test(clean)) {
    if (isZh) {
      const opt1 = '先由总控扫描仓库并按依赖树逐题追问 3~5 题，收敛后落盘 docs/ (推荐)';
      return {
        mode: 'new_requirement',
        question: '检测到新需求意图：是否立即进入内置 grill-me 结构化需求访谈以消除边界歧义？',
        options: [
          opt1,
          '先出最小 MVP 原型范围，跳过细节直接创建首版里程碑',
          '跳过访谈，仅按当前描述直接建单（等同 --skip-grill）',
        ],
        recommended: opt1,
      };
    }
    const opt1 = 'Scan codebase and run 3-5 focused grill-me dependency questions before seeding docs/ (Recommended)';
    return {
      mode: 'new_requirement',
      question: 'New requirement detected: enter structured grill-me discovery before dispatching work?',
      options: [
        opt1,
        'Propose a minimal MVP scope directly and confirm once',
        'Bypass grill-me and enqueue immediately (--skip-grill)',
      ],
      recommended: opt1,
    };
  }

  return null;
}

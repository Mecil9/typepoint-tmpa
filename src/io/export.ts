import { deriveFeatureMatrix, derivePipeline, teamMembersList } from '../core/derive.js';
import type { Event, ProjectState } from '../types.js';

export function exportMarkdownBundle(
  state: ProjectState,
  recentEvents: readonly Event[] = [],
): { roadmapMd: string; reportMd: string } {
  const pipeline = derivePipeline(state.tasks.tasks, state.verifyQueue);
  const matrix = deriveFeatureMatrix(state.plan, state.tasks.tasks);

  const roadmapLines: string[] = [
    `# ${state.project.name} — Roadmap`,
    '',
    state.plan.goal ? `> Goal: ${state.plan.goal}` : '> Goal: (not set)',
    '',
    `Progress: **${pipeline.done}/${pipeline.total}** tasks done · **${pipeline.you}** awaiting human verification`,
    '',
  ];

  for (const ms of matrix.milestones) {
    roadmapLines.push(`## ${ms.title}${ms.due ? ` (Due: ${ms.due})` : ''}`, '');
    const items = state.plan.items.filter((i) => (i.milestone ?? '_unassigned') === ms.id);
    if (items.length === 0) {
      roadmapLines.push('_No items_', '');
      continue;
    }
    for (const item of items) {
      const box = item.status === 'done' ? 'x' : ' ';
      const deps = item.dependsOn && item.dependsOn.length > 0 ? ` (depends: ${item.dependsOn.join(', ')})` : '';
      const src = item.source ? ` (${item.source})` : '';
      roadmapLines.push(`- [${box}] [${item.id}] [${item.priority}] ${item.title}${deps}${src}`);
    }
    roadmapLines.push('');
  }

  const members = teamMembersList(state.team);
  const reportLines: string[] = [
    `# ${state.project.name} — Delivery Report`,
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## Team',
    '',
    ...(members.length
      ? members.map((m) => `- **${m.name}** (${m.role}) — \`${m.kind}\` via \`${m.runtime}\`${m.review ? ' [reviewer]' : ''}`)
      : ['- (no team configured)']),
    '',
    '## Tasks',
    '',
    ...(state.tasks.tasks.length
      ? state.tasks.tasks.map((t) => `- #${t.id} [${t.step}] ${t.title}${t.agent ? ` (@${t.agent})` : ''}`)
      : ['- (no tasks)']),
    '',
    '## Recent Events',
    '',
    ...(recentEvents.length
      ? recentEvents.slice(-30).map((e) => `- #${e.n} [${e.kind}] ${e.who}${e.task ? ` (#${e.task})` : ''}: ${e.text}`)
      : ['- (no events)']),
    '',
  ];

  return {
    roadmapMd: roadmapLines.join('\n'),
    reportMd: reportLines.join('\n'),
  };
}

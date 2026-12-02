import type { PaneHealthRow } from '../../src/types.js';

export const ORCHESTRATOR_RGB = '116, 232, 255';
export const DEPUTY_RGB = '88, 245, 206';
export const AGENT_HUE_SLOTS = [188, 152, 266, 334, 40, 212, 16, 118];

export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function hslToRgbString(h: number, s: number, l: number): string {
  const sn = Math.max(0, Math.min(1, s / 100));
  const ln = Math.max(0, Math.min(1, l / 100));
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) {
    r1 = c;
    g1 = x;
  } else if (hp < 2) {
    r1 = x;
    g1 = c;
  } else if (hp < 3) {
    g1 = c;
    b1 = x;
  } else if (hp < 4) {
    g1 = x;
    b1 = c;
  } else if (hp < 5) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  const m = ln - c / 2;
  const r = Math.round((r1 + m) * 255);
  const g = Math.round((g1 + m) * 255);
  const b = Math.round((b1 + m) * 255);
  return `${r}, ${g}, ${b}`;
}

export function isDeputyAgent(ag: Pick<PaneHealthRow, 'name' | 'role'>, orchestratorName: string): boolean {
  return ag.name !== orchestratorName && (ag.name === 'deputy' || /deputy|辅控|辅助/i.test(ag.role));
}

export function isOrchestratorAgent(ag: Pick<PaneHealthRow, 'name' | 'role'>, orchestratorName: string): boolean {
  return (
    ag.name === orchestratorName ||
    (!isDeputyAgent(ag, orchestratorName) && /orchestrator|总控|主控/i.test(ag.role))
  );
}

export function resolveAgentAccentRgb(index: number, agentName: string | null): string {
  const hue =
    index < AGENT_HUE_SLOTS.length
      ? AGENT_HUE_SLOTS[index]
      : (index * 137.508 + hashSeed(agentName ?? '') * 30) % 360;
  const sat = index < AGENT_HUE_SLOTS.length ? 90 : 88;
  return hslToRgbString(hue, sat, 68);
}

export function buildAgentColorMap(
  agents: Array<Pick<PaneHealthRow, 'name' | 'role'>>,
  orchestratorName = 'lead',
): Map<string, string> {
  const map = new Map<string, string>();
  let orchestrator: Pick<PaneHealthRow, 'name' | 'role'> | null = null;
  let deputy: Pick<PaneHealthRow, 'name' | 'role'> | null = null;
  const workers: Array<Pick<PaneHealthRow, 'name' | 'role'>> = [];

  for (const ag of agents) {
    if (!orchestrator && isOrchestratorAgent(ag, orchestratorName)) {
      orchestrator = ag;
    } else if (!deputy && isDeputyAgent(ag, orchestratorName)) {
      deputy = ag;
    } else {
      workers.push(ag);
    }
  }

  map.set(orchestrator?.name ?? orchestratorName, ORCHESTRATOR_RGB);
  if (deputy) {
    map.set(deputy.name, DEPUTY_RGB);
  }

  const targetWorkers = workers.length > 0 ? workers : agents;
  for (let idx = 0; idx < targetWorkers.length; idx += 1) {
    const ag = targetWorkers[idx];
    if (!map.has(ag.name)) {
      map.set(ag.name, resolveAgentAccentRgb(idx, ag.name));
    }
  }

  return map;
}

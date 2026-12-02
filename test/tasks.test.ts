import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addTaskToState, applyTaskEvent, openTaskOf, queuedTasks } from '../src/core/tasks.js';
import type { TaskState, TeamState } from '../src/types.js';

const team: TeamState = {
  orchestrator: {
    name: 'lead',
    role: 'Orchestrator',
    kind: 'claude',
    runtime: 'mcp',
    model: null,
    permission: 'default',
    review: false,
    pane: null,
    session: null,
    createdBy: 'user',
  },
  agents: [
    {
      name: 'fe',
      role: 'developer',
      kind: 'codex',
      runtime: 'tmux',
      model: null,
      permission: 'default',
      review: false,
      pane: '%1',
      session: null,
      createdBy: 'tmpa',
    },
    {
      name: 'rv',
      role: 'reviewer',
      kind: 'deepseek',
      runtime: 'tmux',
      model: null,
      permission: 'default',
      review: true,
      pane: '%2',
      session: null,
      createdBy: 'tmpa',
    },
  ],
};

describe('tasks state machine', () => {
  it('enforces full delivery -> review -> verify -> done lifecycle', () => {
    let state: TaskState = { next: 1, tasks: [] };
    state = addTaskToState(state, 'Build feature A', 100, { priority: 'P0' });
    assert.equal(queuedTasks(state).length, 1);

    let res = applyTaskEvent(state, { ts: 101, who: 'lead', kind: 'dispatch', text: 'go', task: 1, to: 'fe', file: null }, team, 'human');
    assert.equal(res.error, null);
    state = res.state;
    assert.equal(openTaskOf(state, 'fe')?.id, 1);

    // Busy check prevents second dispatch to fe
    state = addTaskToState(state, 'Task 2', 102);
    const busyRes = applyTaskEvent(state, { ts: 103, who: 'lead', kind: 'dispatch', text: 'go2', task: 2, to: 'fe', file: null }, team, 'human');
    assert.equal(busyRes.error, 'busy');

    res = applyTaskEvent(state, { ts: 104, who: 'fe', kind: 'start', text: 'start', task: 1, to: null, file: null }, team, 'human');
    assert.equal(res.error, null);
    state = res.state;

    res = applyTaskEvent(state, { ts: 105, who: 'fe', kind: 'deliver', text: 'done', task: 1, to: null, file: 'a.ts' }, team, 'human');
    assert.equal(res.error, null);
    state = res.state;

    // Cannot accept before independent review
    const needsRev = applyTaskEvent(state, { ts: 106, who: 'lead', kind: 'accept', text: 'ok', task: 1, to: null, file: null }, team, 'human');
    assert.equal(needsRev.error, 'needs_review');

    // Developer cannot self-review
    const selfRev = applyTaskEvent(state, { ts: 106, who: 'fe', kind: 'review', text: 'begin', task: 1, to: null, file: null }, team, 'human');
    assert.equal(selfRev.error, 'bad_step');

    // Reviewer claims, fails once, developer re-delivers, reviewer passes
    state = applyTaskEvent(state, { ts: 107, who: 'rv', kind: 'review', text: 'begin review', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(openTaskOf(state, 'rv')?.id, 1);
    state = applyTaskEvent(state, { ts: 108, who: 'rv', kind: 'review', text: 'fail: missing test', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(state.tasks[0].step, 'working');

    state = applyTaskEvent(state, { ts: 109, who: 'fe', kind: 'deliver', text: 'added test', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 110, who: 'rv', kind: 'review', text: 'begin', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 111, who: 'rv', kind: 'review', text: 'pass: looks good', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(state.tasks[0].step, 'reviewed');

    state = applyTaskEvent(state, { ts: 112, who: 'lead', kind: 'accept', text: 'accept', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(state.tasks[0].step, 'verify');

    // Human verify reject -> back to working; then back through verify_pass -> done
    state = applyTaskEvent(state, { ts: 113, who: 'user', kind: 'verify_reject', text: 'ui clipped', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(state.tasks[0].step, 'working');

    state = applyTaskEvent(state, { ts: 114, who: 'fe', kind: 'deliver', text: 'fixed', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 115, who: 'rv', kind: 'review', text: 'begin', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 116, who: 'rv', kind: 'review', text: 'pass', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 117, who: 'lead', kind: 'accept', text: 'ok', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 118, who: 'user', kind: 'verify_pass', text: 'lgtm', task: 1, to: null, file: null }, team, 'human').state;
    assert.equal(state.tasks[0].step, 'done');
  });

  it('restores prior active step on block/unblock', () => {
    let state: TaskState = { next: 1, tasks: [] };
    state = addTaskToState(state, 'Task B', 200);
    state = applyTaskEvent(state, { ts: 201, who: 'lead', kind: 'dispatch', text: 'go', task: 1, to: 'fe', file: null }, team, 'none').state;
    state = applyTaskEvent(state, { ts: 202, who: 'fe', kind: 'start', text: 'start', task: 1, to: null, file: null }, team, 'none').state;
    state = applyTaskEvent(state, { ts: 203, who: 'fe', kind: 'blocked', text: 'need api key', task: 1, to: null, file: null }, team, 'none').state;
    assert.equal(state.tasks[0].step, 'blocked');
    state = applyTaskEvent(state, { ts: 204, who: 'fe', kind: 'unblock', text: 'got key', task: 1, to: null, file: null }, team, 'none').state;
    assert.equal(state.tasks[0].step, 'working');
  });

  it('allows single reviewer audit task to be accepted without self-review deadlock while enforcing needs_review on devs', () => {
    let state: TaskState = { next: 1, tasks: [] };
    state = addTaskToState(state, '[rv] Full repo audit', 300);
    state = applyTaskEvent(state, { ts: 301, who: 'lead', kind: 'dispatch', text: 'audit', task: 1, to: 'rv', file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 302, who: 'rv', kind: 'start', text: 'auditing', task: 1, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 303, who: 'rv', kind: 'deliver', text: 'audit report ready', task: 1, to: null, file: null }, team, 'human').state;

    const acc = applyTaskEvent(state, { ts: 304, who: 'lead', kind: 'accept', text: 'ok', task: 1, to: null, file: null }, team, 'human');
    assert.equal(acc.error, null);
    assert.equal(acc.state.tasks[0].step, 'verify');

    // Developer task still enforces independent review
    state = addTaskToState(state, '[fe] Code feature', 305);
    state = applyTaskEvent(state, { ts: 306, who: 'lead', kind: 'dispatch', text: 'go', task: 2, to: 'fe', file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 307, who: 'fe', kind: 'start', text: 'work', task: 2, to: null, file: null }, team, 'human').state;
    state = applyTaskEvent(state, { ts: 308, who: 'fe', kind: 'deliver', text: 'done', task: 2, to: null, file: null }, team, 'human').state;
    const blockedAcc = applyTaskEvent(state, { ts: 309, who: 'lead', kind: 'accept', text: 'skip review', task: 2, to: null, file: null }, team, 'human');
    assert.equal(blockedAcc.error, 'needs_review');
  });
});

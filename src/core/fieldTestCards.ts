import type { FieldTestCard, FieldTestStep } from '../types.js';

export interface ParsedFieldTestCardInput {
  id: string;
  title: string;
  version?: string | null;
  intro?: string | null;
  status?: FieldTestCard['status'];
  hidden?: boolean;
  steps: Array<{
    group?: string;
    action: string;
    expected?: string | null;
    checked?: boolean;
  }>;
  passCriteria?: string | null;
  stopHint?: string | null;
  note?: string | null;
  refPath?: string | null;
  updatedAt?: number;
}

const VERSION_EXTRACT_RE = /\b(v?\d+\.\d+(?:\.\d+)?(?:\s*[（(][^)）]+[)）])?)/i;

/**
 * Split a step line into `{ action, expected }` when it uses explicit delimiters like
 * `做：...｜判过：...` or `... -> 应看到...` / `... → 应该看到...`.
 * Otherwise keeps the full prose in `action` and optionally extracts a trailing `应看到/应显示/应该看到` sentence.
 */
export function splitStepActionAndExpected(rawText: string): { action: string; expected: string | null } {
  const text = rawText.trim();
  if (!text) return { action: '', expected: null };

  // Pattern 1: explicit `｜判过：` or `| 预期：` / `｜预期：`
  const pipeMatch = text.match(/^(.*?)[|｜]\s*(?:判过|预期|应看到|应该看到|expected)\s*[：:]\s*(.+)$/i);
  if (pipeMatch) {
    const cleanedAction = pipeMatch[1]
      .replace(/^【[^】]+】\s*/, (m) => `${m}`)
      .replace(/[|｜]\s*做\s*[：:]\s*/, ' · ')
      .trim();
    return { action: cleanedAction, expected: pipeMatch[2].trim() };
  }

  // Pattern 2: explicit arrow `→ 应看到...` or `-> Expected: ...`
  const arrowMatch = text.match(/^(.*?)\s*(?:→|->)\s*((?:应看到|应该看到|应显示|应直接|expected).*)$/i);
  if (arrowMatch && arrowMatch[1].trim().length >= 4) {
    return { action: arrowMatch[1].trim(), expected: arrowMatch[2].trim() };
  }

  return { action: text, expected: null };
}

/**
 * D26: Generic Markdown parser for user field test cards:
 *   # Card Title (optional version detected from title or metadata line)
 *   Intro paragraph(s)
 *   ## Group Heading
 *   1. Step one...
 *   2. Step two...
 *   (Also supports `- [ ]` / `- [x]` checkbox lists)
 */
export function parseFieldTestCardMarkdown(
  markdown: string,
  options: {
    id: string;
    refPath?: string | null;
    version?: string | null;
    updatedAt?: number;
  },
): FieldTestCard {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let title = options.id;
  let version: string | null = options.version ?? null;
  const introLines: string[] = [];
  let currentGroup = '';
  let seenGroupOrStep = false;
  let passCriteria: string | null = null;
  let stopHint: string | null = null;
  let note: string | null = null;
  const steps: FieldTestStep[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // # H1 Title
    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1 && title === options.id) {
      title = h1[1].trim();
      if (!version) {
        const vm = VERSION_EXTRACT_RE.exec(title);
        if (vm) version = vm[1].trim();
      }
      continue;
    }

    // ## H2 Group
    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      currentGroup = h2[1].trim();
      seenGroupOrStep = true;
      continue;
    }

    // Optional metadata lines before steps: `版本：...` / `判过：...` / `注意：...`
    if (!seenGroupOrStep) {
      const metaVersion = /^(?:版本|环境|设备|version)\s*[：:]\s*(.+)$/i.exec(line);
      if (metaVersion) {
        version = metaVersion[1].trim();
        continue;
      }
      const metaPass = /^(?:判过|通过标准|pass)\s*[：:]\s*(.+)$/i.exec(line);
      if (metaPass) {
        passCriteria = metaPass[1].trim();
        continue;
      }
      const metaStop = /^(?:停手|注意|stop)\s*[：:]\s*(.+)$/i.exec(line);
      if (metaStop) {
        stopHint = metaStop[1].trim();
        continue;
      }
      const metaNote = /^(?:备注|说明|note)\s*[：:]\s*(.+)$/i.exec(line);
      if (metaNote) {
        note = metaNote[1].trim();
        continue;
      }
    }

    // Numbered step `1. ...` or checkbox `- [ ] ...` / `- [x] ...`
    const numStep = /^\d+[.、]\s+(.+)$/.exec(line);
    const chkStep = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (numStep || chkStep) {
      seenGroupOrStep = true;
      const checked = chkStep ? chkStep[1].toLowerCase() === 'x' : false;
      const body = (numStep ? numStep[1] : chkStep![2]).trim();
      const { action, expected } = splitStepActionAndExpected(body);
      const index = steps.length;
      steps.push({
        id: `s-${index + 1}`,
        group: currentGroup,
        index,
        action,
        expected,
        checked,
        checkedAt: null,
      });
      continue;
    }

    if (!seenGroupOrStep) {
      introLines.push(line);
    } else if (steps.length > 0 && !line.startsWith('#')) {
      // Continuation line for the previous step
      const prev = steps[steps.length - 1];
      if (prev.expected) {
        prev.expected = `${prev.expected} ${line}`;
      } else {
        const merged = splitStepActionAndExpected(`${prev.action} ${line}`);
        prev.action = merged.action;
        prev.expected = merged.expected;
      }
    }
  }

  return {
    id: options.id,
    title,
    version,
    intro: introLines.length > 0 ? introLines.join('\n') : null,
    status: 'pending',
    hidden: false,
    steps,
    passCriteria,
    stopHint,
    note,
    refPath: options.refPath ?? null,
    resultNote: null,
    resultBy: null,
    resultAt: null,
    updatedAt: options.updatedAt ?? Math.round(Date.now() / 1000),
  };
}

/**
 * Normalize an incoming field test card input and merge with an existing persisted card
 * so re-imports preserve the user's step checkmarks and submitted pass/fail verdict.
 */
export function mergeFieldTestCardPreservingProgress(
  incoming: ParsedFieldTestCardInput,
  existing: FieldTestCard | null,
): FieldTestCard {
  const prevStepsByAction = new Map<string, FieldTestStep>();
  const prevStepsByIdx = new Map<number, FieldTestStep>();
  if (existing) {
    for (const s of existing.steps) {
      prevStepsByAction.set(`${s.group}::${s.action}`, s);
      prevStepsByIdx.set(s.index, s);
    }
  }

  const steps: FieldTestStep[] = incoming.steps.map((raw, index) => {
    const group = raw.group?.trim() ?? '';
    const split = raw.expected !== undefined
      ? { action: raw.action.trim(), expected: raw.expected ?? null }
      : splitStepActionAndExpected(raw.action);
    const prev = prevStepsByAction.get(`${group}::${split.action}`) ?? prevStepsByIdx.get(index);
    const checked = Boolean(raw.checked || prev?.checked);
    return {
      id: `s-${index + 1}`,
      group,
      index,
      action: split.action,
      expected: split.expected,
      checked,
      checkedAt: checked ? (prev?.checkedAt ?? null) : null,
    };
  });

  // Preserve user-submitted verdict (`passed` / `failed`) across re-syncs unless incoming explicitly overrides
  const keepUserVerdict =
    existing &&
    (existing.status === 'passed' || existing.status === 'failed') &&
    (incoming.status === undefined || incoming.status === 'pending');

  return {
    id: incoming.id.trim(),
    title: incoming.title.trim() || incoming.id.trim(),
    version: incoming.version ?? existing?.version ?? null,
    intro: incoming.intro !== undefined ? incoming.intro : (existing?.intro ?? null),
    status: keepUserVerdict ? existing.status : (incoming.status ?? existing?.status ?? 'pending'),
    hidden: incoming.hidden ?? existing?.hidden ?? false,
    steps,
    passCriteria: incoming.passCriteria !== undefined ? incoming.passCriteria : (existing?.passCriteria ?? null),
    stopHint: incoming.stopHint !== undefined ? incoming.stopHint : (existing?.stopHint ?? null),
    note: incoming.note !== undefined ? incoming.note : (existing?.note ?? null),
    refPath: incoming.refPath !== undefined ? incoming.refPath : (existing?.refPath ?? null),
    resultNote: keepUserVerdict ? existing.resultNote : (existing?.resultNote ?? null),
    resultBy: keepUserVerdict ? existing.resultBy : (existing?.resultBy ?? null),
    resultAt: keepUserVerdict ? existing.resultAt : (existing?.resultAt ?? null),
    updatedAt: incoming.updatedAt ?? Math.round(Date.now() / 1000),
  };
}

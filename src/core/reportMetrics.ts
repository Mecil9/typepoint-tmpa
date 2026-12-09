import type { Language, ReportKind, TokenUsageBucket, TokenUsageReport } from '../types.js';

export type PrimaryReportCategory = 'daily' | 'weekly' | 'monthly' | 'progress' | 'event_daily';

export interface ReportCategoryDef {
  id: PrimaryReportCategory;
  labelZh: string;
  labelEn: string;
}

export const REPORT_CATEGORIES: readonly ReportCategoryDef[] = [
  { id: 'daily', labelZh: '日报', labelEn: 'Daily' },
  { id: 'weekly', labelZh: '周报', labelEn: 'Weekly' },
  { id: 'monthly', labelZh: '月报', labelEn: 'Monthly' },
  { id: 'progress', labelZh: '项目进度', labelEn: 'Progress' },
  { id: 'event_daily', labelZh: '事件日报', labelEn: 'Event Daily' },
] as const;

export function normalizeReportCategory(kind: string): PrimaryReportCategory {
  const k = kind.trim().toLowerCase();
  if (k === 'daily') return 'daily';
  if (k === 'weekly') return 'weekly';
  if (k === 'monthly') return 'monthly';
  if (k === 'progress') return 'progress';
  if (k === 'event_daily' || k === 'event_weekly') return 'event_daily';
  return 'daily';
}

export function reportCategoryLabel(kind: ReportKind | PrimaryReportCategory | string, lang: Language): string {
  const norm = normalizeReportCategory(kind);
  const found = REPORT_CATEGORIES.find((c) => c.id === norm);
  if (!found) return kind;
  return lang === 'zh' ? found.labelZh : found.labelEn;
}

/**
 * D16: Safely coerce number, bigint, or numeric string to non-negative BigInt without overflow.
 */
export function toBigIntSafe(value: unknown): bigint {
  if (typeof value === 'bigint') {
    return value > 0n ? value : 0n;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return 0n;
    return BigInt(Math.trunc(value));
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replaceAll(',', '').replaceAll('_', '');
    if (!cleaned) return 0n;
    if (/^\d+$/.test(cleaned)) {
      return BigInt(cleaned);
    }
    const asNum = Number(cleaned);
    if (Number.isFinite(asNum) && asNum > 0) {
      return BigInt(Math.trunc(asNum));
    }
  }
  return 0n;
}

/**
 * D16: Exact BigInt total across input + cacheRead + cacheWrite + output (never overflows at 100B+ / 100T+).
 */
export function sumTokenBucketBigInt(bucket: TokenUsageBucket | null | undefined): bigint {
  if (!bucket) return 0n;
  const parts =
    toBigIntSafe(bucket.input) +
    toBigIntSafe(bucket.cacheRead) +
    toBigIntSafe(bucket.cacheWrite) +
    toBigIntSafe(bucket.output);
  if (parts > 0n) return parts;
  return toBigIntSafe(bucket.total);
}

function formatScaledBigInt(value: bigint, divisor: bigint, decimals: number, suffix: string): string {
  const scale = 10n ** BigInt(decimals);
  // Half-up rounding in pure BigInt arithmetic.
  const scaled = (value * scale + divisor / 2n) / divisor;
  const whole = scaled / scale;
  const frac = scaled % scale;
  if (decimals <= 0) {
    return `${whole.toString()}${suffix}`;
  }
  const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  return fracStr ? `${whole.toString()}.${fracStr}${suffix}` : `${whole.toString()}${suffix}`;
}

/**
 * D16: Format arbitrarily large token counts (100B+, 1T+, 1P+) cleanly using pure BigInt math.
 */
export function formatLargeTokenCount(value: number | bigint | string | null | undefined): string {
  const n = toBigIntSafe(value);
  if (n === 0n) return '0';
  if (n >= 1_000_000_000_000_000n) return formatScaledBigInt(n, 1_000_000_000_000_000n, 2, 'P');
  if (n >= 1_000_000_000_000n) return formatScaledBigInt(n, 1_000_000_000_000n, 2, 'T');
  if (n >= 1_000_000_000n) return formatScaledBigInt(n, 1_000_000_000n, 2, 'B');
  if (n >= 1_000_000n) return formatScaledBigInt(n, 1_000_000n, 2, 'M');
  if (n >= 1_000n) return formatScaledBigInt(n, 1_000n, 1, 'K');
  return n.toString();
}

/**
 * Format exact comma-separated BigInt string with optional Chinese 亿/万亿 hint for hover tooltips.
 */
export function formatExactTokenCount(value: number | bigint | string | null | undefined, lang: Language = 'en'): string {
  const n = toBigIntSafe(value);
  const s = n.toString();
  const withCommas = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (lang === 'zh') {
    if (n >= 1_000_000_000_000n) {
      return `${withCommas}（约 ${formatScaledBigInt(n, 1_000_000_000_000n, 2, ' 万亿')}）`;
    }
    if (n >= 100_000_000n) {
      return `${withCommas}（约 ${formatScaledBigInt(n, 100_000_000n, 2, ' 亿')}）`;
    }
  }
  return withCommas;
}

/**
 * Exact BigInt share percentage (0..100, 1 decimal place).
 */
export function computeTokenSharePct(part: bigint, total: bigint): number {
  if (total <= 0n || part <= 0n) return 0;
  const tenths = (part * 1000n) / total;
  return Math.min(100, Number(tenths) / 10);
}

/**
 * Resolve model breakdown from TokenUsageReport (`byModel` preferred, falling back to `byTool`).
 */
export function resolveTokenByModel(report: TokenUsageReport | null | undefined): {
  rows: TokenUsageBucket[];
  source: 'model' | 'tool';
} {
  if (!report) return { rows: [], source: 'model' };
  if (report.byModel && report.byModel.length > 0) {
    return { rows: report.byModel, source: 'model' };
  }
  return { rows: report.byTool ?? [], source: 'tool' };
}

export function formatBytesCompact(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

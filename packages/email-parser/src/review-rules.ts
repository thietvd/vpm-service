import type { ReviewRule } from './types.js';

export const DEFAULT_REVIEW_RULES: ReviewRule[] = [
  { match: 'prefix', pattern: 'Laser Printer' },
  { match: 'contains', pattern: 'Open slow transaction' },
];

export function matchesReviewRules(problemFirstLine: string, rules: ReviewRule[]): boolean {
  if (problemFirstLine.length === 0) {
    return false;
  }

  const lower = problemFirstLine.toLowerCase();
  for (const rule of rules) {
    const pattern = rule.pattern.toLowerCase();
    if (pattern.length === 0) {
      continue;
    }
    if (rule.match === 'prefix' && lower.startsWith(pattern)) {
      return true;
    }
    if (rule.match === 'contains' && lower.includes(pattern)) {
      return true;
    }
  }

  return false;
}

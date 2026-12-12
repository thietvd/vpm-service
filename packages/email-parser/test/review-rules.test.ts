import { describe, expect, it } from 'vitest';
import { DEFAULT_REVIEW_RULES, matchesReviewRules } from '../src/review-rules.js';

describe('matchesReviewRules', () => {
  it('matches prefix rule case-insensitively and only at start', () => {
    expect(matchesReviewRules('Laser Printer - A4 Printer Error', DEFAULT_REVIEW_RULES)).toBe(true);
    expect(matchesReviewRules('laser printer x', DEFAULT_REVIEW_RULES)).toBe(true);
    expect(matchesReviewRules('Lỗi Laser Printer', DEFAULT_REVIEW_RULES)).toBe(false);
  });

  it('matches contains rule case-insensitively', () => {
    expect(matchesReviewRules('Open slow transaction', DEFAULT_REVIEW_RULES)).toBe(true);
    expect(matchesReviewRules('Lỗi Open slow transaction tại quầy', DEFAULT_REVIEW_RULES)).toBe(
      true,
    );
    expect(matchesReviewRules('lỗi OPEN SLOW TRANSACTION', DEFAULT_REVIEW_RULES)).toBe(true);
  });

  it('returns false when no rule matches or input is empty', () => {
    expect(matchesReviewRules('Printer Laser', DEFAULT_REVIEW_RULES)).toBe(false);
    expect(
      matchesReviewRules('Card Reader - The device is powered off', DEFAULT_REVIEW_RULES),
    ).toBe(false);
    expect(matchesReviewRules('', DEFAULT_REVIEW_RULES)).toBe(false);
  });

  it('returns false when rules list is empty', () => {
    expect(matchesReviewRules('Laser Printer - A4 Printer Error', [])).toBe(false);
  });
});

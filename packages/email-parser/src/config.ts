import { DEFAULT_REVIEW_RULES } from './review-rules.js';
import type { ParserConfig } from './types.js';

export const TPBANK_TMS_CONFIG: ParserConfig = {
  allowedSenders: ['support.vhml@tpb.com.vn'],
  systemSenders: [],
  subjectRegex: /\bKPSC\b/,
  requireDmarcPass: true,
  reviewRules: DEFAULT_REVIEW_RULES,
  repeatWindowHours: 24,
};

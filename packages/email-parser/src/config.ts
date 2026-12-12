import type { ParserConfig } from './types.js';

export const TPBANK_TMS_CONFIG: ParserConfig = {
  allowedSenders: ['support.vhml@tpb.com.vn'],
  systemSenders: [],
  subjectRegex: /\bKPSC\b/,
  requireDmarcPass: true,
  reviewRules: [],
  repeatWindowHours: 24,
};

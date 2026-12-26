import { emailTemplateDefinitionSchema } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { parserConfigFrom, TPBANK_TMS_TEMPLATE } from '../src/config.js';
import type { ReviewRule } from '../src/types.js';

describe('TPBANK_TMS_TEMPLATE', () => {
  it('T04-02 passes emailTemplateDefinitionSchema without changing the data', () => {
    const result = emailTemplateDefinitionSchema.safeParse(TPBANK_TMS_TEMPLATE);

    expect(result.success).toBe(true);
    expect(result.data).toStrictEqual(TPBANK_TMS_TEMPLATE);
  });
});

describe('parserConfigFrom', () => {
  it('T04-07 does not keep references to the input arrays', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE);
    const systemSenders = ['system@example.com'];
    const reviewRules: ReviewRule[] = [{ match: 'prefix', pattern: 'Laser Printer' }];

    const cfg = parserConfigFrom(template, { systemSenders, reviewRules });

    template.condition.sender.push('other@example.com');
    systemSenders.push('second@example.com');
    reviewRules[0]!.pattern = 'Changed';
    reviewRules.push({ match: 'contains', pattern: 'slow' });
    template.fields.step.allowed.pop();

    expect(cfg.allowedSenders).toStrictEqual(TPBANK_TMS_TEMPLATE.condition.sender);
    expect(cfg.systemSenders).toStrictEqual(['system@example.com']);
    expect(cfg.reviewRules).toStrictEqual([{ match: 'prefix', pattern: 'Laser Printer' }]);
    expect(cfg.fields.step.allowed).toStrictEqual(TPBANK_TMS_TEMPLATE.fields.step.allowed);
  });
});

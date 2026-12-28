import { isDeepStrictEqual } from 'node:util';
import { emailTemplateDefinitionSchema } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { parserConfigFrom, TPBANK_TMS_TEMPLATE } from '../src/config.js';
import type { ReviewRule } from '../src/types.js';

const SYSTEM_SENDER = 'system@example.com';
const EXTRA_ALLOWED_SENDER = 'other@example.com';
const EXTRA_SYSTEM_SENDER = 'second@example.com';

describe('TPBANK_TMS_TEMPLATE', () => {
  it('T04-02 passes emailTemplateDefinitionSchema without changing the data', () => {
    const result = emailTemplateDefinitionSchema.safeParse(TPBANK_TMS_TEMPLATE);

    expect(result.success).toBe(true);
    expectSafe(
      isDeepStrictEqual(result.data, TPBANK_TMS_TEMPLATE),
      'template schema output must match TPBANK_TMS_TEMPLATE',
    );
  });
});

describe('parserConfigFrom', () => {
  it('T04-07 does not keep references to the input arrays', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE);
    const systemSenders = [SYSTEM_SENDER];
    const reviewRules: ReviewRule[] = [{ match: 'prefix', pattern: 'Laser Printer' }];

    const cfg = parserConfigFrom(template, { systemSenders, reviewRules });

    template.condition.sender.push(EXTRA_ALLOWED_SENDER);
    systemSenders.push(EXTRA_SYSTEM_SENDER);
    reviewRules[0]!.pattern = 'Changed';
    reviewRules.push({ match: 'contains', pattern: 'slow' });
    template.fields.step.allowed.pop();

    expectSafe(
      isDeepStrictEqual(cfg.allowedSenders, TPBANK_TMS_TEMPLATE.condition.sender),
      'allowedSenders must not be mutated',
    );
    expectSafe(
      isDeepStrictEqual(cfg.systemSenders, [SYSTEM_SENDER]),
      'systemSenders must not be mutated',
    );
    expect(cfg.reviewRules).toStrictEqual([{ match: 'prefix', pattern: 'Laser Printer' }]);
    expect(cfg.fields.step.allowed).toStrictEqual(TPBANK_TMS_TEMPLATE.fields.step.allowed);
  });
});

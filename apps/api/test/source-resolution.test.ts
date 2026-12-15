import { processBatch } from '@vpm/email-parser';
import { toVnIso } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import * as emailParserSrc from '../../../packages/email-parser/src/index.js';
import * as sharedSrc from '../../../packages/shared/src/index.js';

describe('workspace source resolution in Vitest (@vpm/api)', () => {
  it('resolves @vpm/shared directly to source module (not dist)', () => {
    expect(toVnIso).toBe(sharedSrc.toVnIso);
  });

  it('resolves @vpm/email-parser directly to source module (not dist)', () => {
    expect(processBatch).toBe(emailParserSrc.processBatch);
  });
});

import { EMAIL_STATES, toVnIso } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import * as sharedSrc from '../../shared/src/index.js';

describe('workspace source resolution in Vitest (@vpm/email-parser)', () => {
  it('resolves @vpm/shared directly to source module (not dist)', () => {
    expect(EMAIL_STATES).toBe(sharedSrc.EMAIL_STATES);
    expect(toVnIso).toBe(sharedSrc.toVnIso);
  });
});

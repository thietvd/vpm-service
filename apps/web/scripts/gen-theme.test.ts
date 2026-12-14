import { describe, expect, it } from 'vitest';
import { parseTokens } from './gen-theme.ts';

const VALID_SAMPLE = `---
version: alpha
name: Sample
colors:
  primary: "#2563eb"
  on-primary: "#ffffff"
typography:
  body-md:
    fontFamily: "system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
rounded:
  md: 10px
spacing:
  lg: 16px
motion:
  fast:
    duration: 150ms
    delay: 0ms
    timingFunction: ease
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
---

# Sample
`;

describe('parseTokens', () => {
  it('parses required groups and resolves token references', () => {
    const tokens = parseTokens(VALID_SAMPLE);
    expect(tokens.colors.primary).toBe('#2563eb');
    expect(tokens.components['button-primary']).toEqual({
      backgroundColor: '#2563eb',
      textColor: '#ffffff',
      typography: {
        fontFamily: 'system-ui, sans-serif',
        fontSize: '14px',
        fontWeight: 400,
        lineHeight: 1.5,
      },
      rounded: '10px',
    });
  });

  it('throws an error naming the missing group when colors is omitted', () => {
    const missingColors = `---
version: alpha
typography: {}
rounded: {}
spacing: {}
motion: {}
components: {}
---
`;
    expect(() => parseTokens(missingColors)).toThrow(/colors/);
  });
});

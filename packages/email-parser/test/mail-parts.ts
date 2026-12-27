/** Mails with an exact number of parts. The mail itself counts as one, and so does each multipart. */

const emlOf = (...lines: string[]) => Buffer.from(lines.join('\r\n'), 'utf8');

/** Parts inside each other, with the text in the innermost one. */
export const nested = (parts: number, type = 'multipart/mixed', textType = 'text/plain') => {
  const levels = parts - 1;
  return emlOf(
    ...Array.from({ length: levels }, (_, i) => [
      `Content-Type: ${type}; boundary=b${i}`,
      '',
      `--b${i}`,
    ]).flat(),
    `Content-Type: ${textType}`,
    '',
    'innermost',
    '',
  );
};

/** Parts next to each other; the text is in the last one. */
export const sideBySide = (parts: number, textType = 'text/plain') =>
  emlOf(
    'Content-Type: multipart/mixed; boundary=b',
    '',
    ...Array.from({ length: parts - 2 }, () => ['--b', 'Content-Type: text/html', '', '']).flat(),
    '--b',
    `Content-Type: ${textType}`,
    '',
    'innermost',
    '--b--',
    '',
  );

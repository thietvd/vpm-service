import { visibleLines } from './html.js';
import type { IntroForm, IntroResult } from './types.js';

const DEAR_PREFIX_REGEX = /^dear/i;
const INTRO_FORM_C_REGEX = /^Máy\s+(?:CRS|VTM|CDM)\s+.+?\s+\d{8}\s+đang lỗi\s+(.+)$/iu;
const INTRO_GENERAL_REGEX =
  /^(Máy đang|Anh\\Ch[iị])\s+(?:(In Progress|Completed|Pending Arrival)\s+)?lỗi\s+(.+)$/iu;
const FAULT_CATEGORY_SPLIT_REGEX = /\s+phân loại/iu;
const FAULT_CATEGORY_REGEX = /phân loại(?: lỗi)?\s+(.+)$/iu;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function extractFaultCategory(introText: string): string | null {
  const match = FAULT_CATEGORY_REGEX.exec(introText);
  if (!match?.[1]) {
    return null;
  }
  const cleaned = collapseWhitespace(match[1]);
  return cleaned.length > 0 ? cleaned : null;
}

const isKnownIntro = (line: string): boolean =>
  INTRO_FORM_C_REGEX.test(line) || INTRO_GENERAL_REGEX.test(line);

/**
 * The lines of a mail that may be its intro. A line in a table must be a whole known intro, as in a
 * mail inside a layout table: any other table can hold an amount of money, which must not come out.
 */
export function introLines(html: string): string[] {
  return visibleLines(html)
    .filter(({ text, isInTable }) => !isInTable || isKnownIntro(collapseWhitespace(text)))
    .map(({ text }) => text);
}

export function parseIntro(lines: string[]): IntroResult {
  let introText = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (!DEAR_PREFIX_REGEX.test(trimmed)) {
      introText = trimmed;
      break;
    }
  }

  if (introText.length === 0) {
    return {
      introText: '',
      introForm: null,
      introFaultName: '',
      faultCategory: null,
    };
  }

  // With single spaces: the patterns take seconds on a line with thousands of them.
  const line = collapseWhitespace(introText);
  const faultCategory = extractFaultCategory(line);

  let introForm: IntroForm | null = null;
  let rawFault = '';

  const formCMatch = INTRO_FORM_C_REGEX.exec(line);
  if (formCMatch?.[1]) {
    introForm = 'c';
    rawFault = formCMatch[1];
  } else {
    const generalMatch = INTRO_GENERAL_REGEX.exec(line);
    if (generalMatch?.[1] && generalMatch[3]) {
      const prefix = generalMatch[1].toLowerCase();
      const status = generalMatch[2]?.toLowerCase();
      if (!status) {
        introForm = 'a';
      } else if (prefix === 'máy đang' && status === 'in progress') {
        introForm = 'b';
      } else {
        introForm = 'd';
      }
      rawFault = generalMatch[3];
    }
  }

  const faultBeforeCategory = rawFault.split(FAULT_CATEGORY_SPLIT_REGEX)[0] ?? '';
  const introFaultName = introForm === null ? '' : collapseWhitespace(faultBeforeCategory);

  return {
    introText,
    introForm,
    introFaultName,
    faultCategory,
  };
}

export function resolveFaultName(problemFirstLine: string, intro: IntroResult): string {
  return problemFirstLine.length > 0 ? problemFirstLine : intro.introFaultName;
}

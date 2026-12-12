import { cellLines } from './html.js';
import type { TowerResult, TowerSide } from './types.js';

const LEADING_TOWER_RE = /^(left|right)\b\s*(.*)$/i;
const NOTE_LINE_TOWER_RE = /^(left|right)\b/i;
const RIGHT_KEYWORDS_RE =
  /dispenser|deposit|acceptor|cash|\bcdm\b|\bcrm\b|shutter|tiền|note|\bepp\b|encryptor/;

/**
 * Infers tower side from problem lines when the Tower cell has no leading LEFT/RIGHT.
 */
function inferTowerV1(problemLines: string[]): TowerSide {
  const noteLines = problemLines.slice(1);
  const lastNoteLine = noteLines[noteLines.length - 1];
  if (lastNoteLine !== undefined) {
    const noteMatch = NOTE_LINE_TOWER_RE.exec(lastNoteLine);
    if (noteMatch?.[1] !== undefined) {
      return noteMatch[1].toUpperCase() as TowerSide;
    }
  }

  const combined = problemLines.join(' ').toLowerCase();
  if (RIGHT_KEYWORDS_RE.test(combined)) {
    return 'RIGHT';
  }

  return 'LEFT';
}

/**
 * Parses the Tower cell and falls back to tower_v1 inference when needed.
 */
export function parseTower(towerCell: string, problemLines: string[]): TowerResult {
  const towerKey = cellLines(towerCell).join(' ');
  const leadingMatch = LEADING_TOWER_RE.exec(towerKey);

  if (leadingMatch?.[1] !== undefined) {
    const tower = leadingMatch[1].toUpperCase() as TowerSide;
    const rest = (leadingMatch[2] ?? '').trim();
    return {
      tower,
      towerNote: rest === '' ? null : rest,
      towerInferred: false,
      towerRawKind: rest === '' ? 'EXACT' : 'LEADING_WITH_NOTE',
      towerKey,
    };
  }

  return {
    tower: inferTowerV1(problemLines),
    towerNote: towerKey === '' ? null : towerKey,
    towerInferred: true,
    towerRawKind: towerKey === '' ? 'EMPTY' : 'MIXED_TEXT',
    towerKey,
  };
}

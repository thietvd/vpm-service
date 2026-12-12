import { describe, expect, it } from 'vitest';
import { parseTower } from '../src/tower.js';

describe('parseTower', () => {
  it('parses exact RIGHT value', () => {
    expect(parseTower('Right', ['Dispenser error'])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: false,
      towerRawKind: 'EXACT',
      towerKey: 'Right',
    });
  });

  it('parses exact LEFT value case-insensitively', () => {
    expect(parseTower('left', ['Card Reader'])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: false,
      towerRawKind: 'EXACT',
      towerKey: 'left',
    });
  });

  it('parses leading LEFT/RIGHT with note as LEADING_WITH_NOTE', () => {
    expect(parseTower('Left kén Finger', ['kén Finger'])).toEqual({
      tower: 'LEFT',
      towerNote: 'kén Finger',
      towerInferred: false,
      towerRawKind: 'LEADING_WITH_NOTE',
      towerKey: 'Left kén Finger',
    });
  });

  it('normalizes multi-line towerCell into towerKey', () => {
    expect(parseTower('\u00a0Left\n  ghi chú  ', ['Card Reader'])).toEqual({
      tower: 'LEFT',
      towerNote: 'ghi chú',
      towerInferred: false,
      towerRawKind: 'LEADING_WITH_NOTE',
      towerKey: 'Left ghi chú',
    });
  });

  it('infers RIGHT from Vietnamese cash keywords when towerCell is empty', () => {
    expect(parseTower('', ['Máy báo lỗi kén tiền nhiều'])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it('infers LEFT and preserves mixed text in towerNote when towerCell is non-leading text', () => {
    expect(parseTower('Lỗi camera timeout', ['Lỗi camera timeout'])).toEqual({
      tower: 'LEFT',
      towerNote: 'Lỗi camera timeout',
      towerInferred: true,
      towerRawKind: 'MIXED_TEXT',
      towerKey: 'Lỗi camera timeout',
    });
  });

  it('applies tower_v1 rule (1) using the last line of problemLines.slice(1)', () => {
    expect(parseTower('', ['Lỗi X', 'ghi chú', 'Right'])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });

    expect(parseTower('', ['Dispenser error', 'Left - ghi chú'])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it('does not apply tower_v1 rule (1) to the first line of problemLines', () => {
    expect(parseTower('', ['Right'])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it('defaults to LEFT when towerCell and problemLines are empty', () => {
    expect(parseTower('', [])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it('matches whole words for cdm, crm, epp so stepper does not match epp', () => {
    expect(parseTower('', ['Receipt printer stepper motor error'])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });

    expect(parseTower('', ['Lỗi cdmx và scrm'])).toEqual({
      tower: 'LEFT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });

    expect(parseTower('', ['EPP keyboard error'])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it('does not match Leftover in rule (1) and falls through to rule (2) for note', () => {
    expect(parseTower('', ['Lỗi X', 'Leftover note'])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it.each([
    'dispenser',
    'deposit',
    'acceptor',
    'cash',
    'cdm',
    'crm',
    'shutter',
    'tiền',
    'note',
    'epp',
    'encryptor',
  ])('infers RIGHT for rule (2) keyword %s on second line of problemLines', (keyword) => {
    expect(parseTower('', ['Lỗi chung', `chi tiết ${keyword}`])).toEqual({
      tower: 'RIGHT',
      towerNote: null,
      towerInferred: true,
      towerRawKind: 'EMPTY',
      towerKey: '',
    });
  });

  it.each(['scdm', 'eppx', 'xcrm'])(
    'does not match partial word %s on second line and falls back to LEFT',
    (word) => {
      expect(parseTower('', ['Lỗi chung', `mã ${word}`])).toEqual({
        tower: 'LEFT',
        towerNote: null,
        towerInferred: true,
        towerRawKind: 'EMPTY',
        towerKey: '',
      });
    },
  );

  it.each(['Leftover', 'Rightx'])(
    'treats %s in Tower cell as MIXED_TEXT and infers via tower_v1',
    (towerCell) => {
      expect(parseTower(towerCell, ['Card Reader'])).toEqual({
        tower: 'LEFT',
        towerNote: towerCell,
        towerInferred: true,
        towerRawKind: 'MIXED_TEXT',
        towerKey: towerCell,
      });

      expect(parseTower(towerCell, ['Dispenser error'])).toEqual({
        tower: 'RIGHT',
        towerNote: towerCell,
        towerInferred: true,
        towerRawKind: 'MIXED_TEXT',
        towerKey: towerCell,
      });
    },
  );
});

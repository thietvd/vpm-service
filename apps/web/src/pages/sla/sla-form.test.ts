import type { SlaCommitmentDto, SlaConfigDto, SlaLevelDto } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import {
  buildConfigUpdate,
  buildLevelUpdate,
  draftFromConfig,
  draftFromLevel,
  mergeConfigDraft,
  mergeLevelDraft,
  parseDecimal,
  type ConfigDraft,
  type LevelDraft,
} from './sla-form';

function makeCommitment(overrides: Partial<SlaCommitmentDto> = {}): SlaCommitmentDto {
  return {
    id: 1,
    sla_level_id: 10,
    with_part: false,
    response_hours: 1.5,
    handling_hours: 3,
    tat_hours: 6,
    early_arrival_warn_minutes: 60,
    version: 3,
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function makeLevel(overrides: Partial<SlaLevelDto> = {}): SlaLevelDto {
  return {
    id: 10,
    name: 'Mức A',
    active: true,
    commitments: {
      without_part: makeCommitment({ id: 1, with_part: false, version: 3 }),
      with_part: makeCommitment({
        id: 2,
        with_part: true,
        response_hours: 2,
        handling_hours: 4,
        tat_hours: 8,
        early_arrival_warn_minutes: null,
        version: 7,
      }),
    },
    created_at: '2026-12-20T08:00:00+07:00',
    updated_at: '2026-12-20T08:00:00+07:00',
    ...overrides,
  };
}

function makeConfig(overrides: Partial<SlaConfigDto> = {}): SlaConfigDto {
  return {
    customer_id: 22,
    feedback_threshold_minutes: 30,
    early_arrival_warn_minutes: 180,
    subtract_pause: false,
    running_hours_per_day: 13,
    rule_version: 2,
    is_default: false,
    ...overrides,
  };
}

describe('pages/sla/sla-form (11-F1 to 11-F6)', () => {
  it('11-F1: parseDecimal parses dot/comma decimals up to 2 places and rejects invalid formats', () => {
    expect(parseDecimal('1.5')).toBe(1.5);
    expect(parseDecimal('1,5')).toBe(1.5);
    expect(parseDecimal('1000')).toBe(1000);
    expect(parseDecimal(' 2 ')).toBe(2);
    expect(parseDecimal('1,50')).toBe(1.5);

    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('   ')).toBeNull();
    expect(parseDecimal('1.555')).toBeNull();
    expect(parseDecimal('1e3')).toBeNull();
    expect(parseDecimal('-1')).toBeNull();
    expect(parseDecimal('1,5,0')).toBeNull();
  });

  it('11-F2: buildLevelUpdate sends only changed fields and treats equivalent formatting as unchanged', () => {
    const base = makeLevel();

    // Only name changed
    const nameOnly = buildLevelUpdate({ ...draftFromLevel(base), name: 'Mức B' }, base);
    expect(nameOnly.ok).toBe(true);
    if (nameOnly.ok) {
      expect(nameOnly.changed).toBe(true);
      expect(Object.hasOwn(nameOnly.input, 'name')).toBe(true);
      expect(Object.hasOwn(nameOnly.input, 'active')).toBe(false);
      expect(Object.hasOwn(nameOnly.input, 'commitments')).toBe(false);
      expect(nameOnly.input.name).toBe('Mức B');
    }

    // Only active changed
    const activeOnly = buildLevelUpdate({ ...draftFromLevel(base), active: false }, base);
    expect(activeOnly.ok).toBe(true);
    if (activeOnly.ok) {
      expect(activeOnly.changed).toBe(true);
      expect(Object.hasOwn(activeOnly.input, 'name')).toBe(false);
      expect(Object.hasOwn(activeOnly.input, 'active')).toBe(true);
      expect(Object.hasOwn(activeOnly.input, 'commitments')).toBe(false);
      expect(activeOnly.input.active).toBe(false);
    }

    // Only without_part changed
    const withoutOnlyDraft = draftFromLevel(base);
    withoutOnlyDraft.without_part.tat_hours = '7.5';
    const withoutOnly = buildLevelUpdate(withoutOnlyDraft, base);
    expect(withoutOnly.ok).toBe(true);
    if (withoutOnly.ok) {
      expect(withoutOnly.changed).toBe(true);
      expect(Object.hasOwn(withoutOnly.input, 'name')).toBe(false);
      expect(Object.hasOwn(withoutOnly.input, 'active')).toBe(false);
      expect(withoutOnly.input.commitments).toHaveLength(1);
      expect(withoutOnly.input.commitments?.[0]?.with_part).toBe(false);
      expect(withoutOnly.input.commitments?.[0]?.tat_hours).toBe(7.5);
    }

    // Only with_part changed
    const withOnlyDraft = draftFromLevel(base);
    withOnlyDraft.with_part.handling_hours = '5';
    const withOnly = buildLevelUpdate(withOnlyDraft, base);
    expect(withOnly.ok).toBe(true);
    if (withOnly.ok) {
      expect(withOnly.changed).toBe(true);
      expect(Object.hasOwn(withOnly.input, 'name')).toBe(false);
      expect(Object.hasOwn(withOnly.input, 'active')).toBe(false);
      expect(withOnly.input.commitments).toHaveLength(1);
      expect(withOnly.input.commitments?.[0]?.with_part).toBe(true);
      expect(withOnly.input.commitments?.[0]?.handling_hours).toBe(5);
    }

    // Only early_arrival_warn_minutes cleared to empty -> null
    const clearWarnDraft = draftFromLevel(base);
    clearWarnDraft.without_part.early_arrival_warn_minutes = '   ';
    const clearWarn = buildLevelUpdate(clearWarnDraft, base);
    expect(clearWarn.ok).toBe(true);
    if (clearWarn.ok) {
      expect(clearWarn.changed).toBe(true);
      expect(clearWarn.input.commitments).toHaveLength(1);
      expect(clearWarn.input.commitments?.[0]?.early_arrival_warn_minutes).toBeNull();
    }

    // Formatting-only differences: "1,50", extra spaces in name, whitespace for null warn
    const formatOnlyDraft = draftFromLevel(base);
    formatOnlyDraft.name = '  Mức A  ';
    formatOnlyDraft.without_part.response_hours = '1,50';
    formatOnlyDraft.with_part.early_arrival_warn_minutes = '   ';
    const formatOnly = buildLevelUpdate(formatOnlyDraft, base);
    expect(formatOnly.ok).toBe(true);
    if (formatOnly.ok) {
      expect(formatOnly.changed).toBe(false);
      expect(Object.hasOwn(formatOnly.input, 'name')).toBe(false);
      expect(Object.hasOwn(formatOnly.input, 'active')).toBe(false);
      expect(Object.hasOwn(formatOnly.input, 'commitments')).toBe(false);
    }

    // Null warn with empty string stays unchanged
    const emptyWarnDraft = draftFromLevel(base);
    emptyWarnDraft.with_part.early_arrival_warn_minutes = '';
    const emptyWarn = buildLevelUpdate(emptyWarnDraft, base);
    expect(emptyWarn.ok).toBe(true);
    if (emptyWarn.ok) {
      expect(emptyWarn.changed).toBe(false);
    }
  });

  it('11-F3: buildLevelUpdate assigns each branch its own base_version and null for unconfigured branch', () => {
    const bothConfigured = makeLevel();
    const draftBoth = draftFromLevel(bothConfigured);
    draftBoth.without_part.response_hours = '2';
    draftBoth.with_part.response_hours = '3';
    const resBoth = buildLevelUpdate(draftBoth, bothConfigured);
    expect(resBoth.ok).toBe(true);
    if (resBoth.ok) {
      const without = resBoth.input.commitments?.find((c) => c.with_part === false);
      const withPart = resBoth.input.commitments?.find((c) => c.with_part === true);
      expect(without?.base_version).toBe(3);
      expect(withPart?.base_version).toBe(7);
    }

    const oneUnconfigured = makeLevel({
      commitments: {
        without_part: makeCommitment({ with_part: false, version: 3 }),
        with_part: null,
      },
    });
    const draftOne = draftFromLevel(oneUnconfigured);
    draftOne.with_part = {
      response_hours: '2',
      handling_hours: '4',
      tat_hours: '8',
      early_arrival_warn_minutes: '',
    };
    const resOne = buildLevelUpdate(draftOne, oneUnconfigured);
    expect(resOne.ok).toBe(true);
    if (resOne.ok) {
      expect(resOne.input.commitments).toHaveLength(1);
      expect(resOne.input.commitments?.[0]?.with_part).toBe(true);
      expect(resOne.input.commitments?.[0]?.base_version).toBeNull();
    }
  });

  it('11-F4: commitment branch rules and numeric boundaries for hours and minutes', () => {
    const emptyBase = makeLevel({
      commitments: { without_part: null, with_part: null },
    });

    // 1. Unconfigured and all 4 fields empty -> not sent, no error
    const untouched = buildLevelUpdate(
      { ...draftFromLevel(emptyBase), name: 'Mức A mới' },
      emptyBase,
    );
    expect(untouched.ok).toBe(true);
    if (untouched.ok) {
      expect(Object.hasOwn(untouched.input, 'commitments')).toBe(false);
    }

    // 2. Unconfigured with at least one field -> all 3 hours required
    const partialDraft = draftFromLevel(emptyBase);
    partialDraft.without_part.early_arrival_warn_minutes = '30';
    const partialRes = buildLevelUpdate(partialDraft, emptyBase);
    expect(partialRes.ok).toBe(false);
    if (!partialRes.ok) {
      expect(partialRes.errors['without_part.response_hours']).toBeTruthy();
      expect(partialRes.errors['without_part.handling_hours']).toBeTruthy();
      expect(partialRes.errors['without_part.tat_hours']).toBeTruthy();
    }

    // 3. Configured branch with one hour cleared -> error
    const configuredBase = makeLevel();
    const clearedDraft = draftFromLevel(configuredBase);
    clearedDraft.without_part.handling_hours = '';
    const clearedRes = buildLevelUpdate(clearedDraft, configuredBase);
    expect(clearedRes.ok).toBe(false);
    if (!clearedRes.ok) {
      expect(clearedRes.errors['without_part.handling_hours']).toBeTruthy();
    }

    // 4. Empty warn minutes sends null
    const validMinDraft = draftFromLevel(emptyBase);
    validMinDraft.without_part = {
      response_hours: '0.01',
      handling_hours: '1000',
      tat_hours: '0,01',
      early_arrival_warn_minutes: '',
    };
    const validMinRes = buildLevelUpdate(validMinDraft, emptyBase);
    expect(validMinRes.ok).toBe(true);
    if (validMinRes.ok) {
      expect(validMinRes.input.commitments?.[0]?.response_hours).toBe(0.01);
      expect(validMinRes.input.commitments?.[0]?.handling_hours).toBe(1000);
      expect(validMinRes.input.commitments?.[0]?.early_arrival_warn_minutes).toBeNull();
    }

    // Hours boundaries: 0 and 1000.01 invalid
    const badHoursDraft = draftFromLevel(emptyBase);
    badHoursDraft.without_part = {
      response_hours: '0',
      handling_hours: '1000.01',
      tat_hours: '1.123',
      early_arrival_warn_minutes: '',
    };
    const badHoursRes = buildLevelUpdate(badHoursDraft, emptyBase);
    expect(badHoursRes.ok).toBe(false);
    if (!badHoursRes.ok) {
      expect(badHoursRes.errors['without_part.response_hours']).toBeTruthy();
      expect(badHoursRes.errors['without_part.handling_hours']).toBeTruthy();
      expect(badHoursRes.errors['without_part.tat_hours']).toBeTruthy();
    }

    // Minutes boundaries: 1 and 60000 valid; 0, 60001, 1.5 invalid
    for (const validMin of ['1', '60000']) {
      const d = draftFromLevel(emptyBase);
      d.without_part = {
        response_hours: '1',
        handling_hours: '2',
        tat_hours: '4',
        early_arrival_warn_minutes: validMin,
      };
      const r = buildLevelUpdate(d, emptyBase);
      expect(r.ok).toBe(true);
    }

    for (const badMin of ['0', '60001', '1.5', '1,5']) {
      const d = draftFromLevel(emptyBase);
      d.without_part = {
        response_hours: '1',
        handling_hours: '2',
        tat_hours: '4',
        early_arrival_warn_minutes: badMin,
      };
      const r = buildLevelUpdate(d, emptyBase);
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.errors['without_part.early_arrival_warn_minutes']).toBeTruthy();
      }
    }
  });

  it('11-F5: buildConfigUpdate handles is_default, unchanged saved config, and running_hours_per_day bounds', () => {
    const defaultCfg = makeConfig({ is_default: true, rule_version: null });
    const resDefault = buildConfigUpdate(draftFromConfig(defaultCfg), defaultCfg);
    expect(resDefault.ok).toBe(true);
    if (resDefault.ok) {
      expect(resDefault.changed).toBe(true);
      expect(resDefault.input).toStrictEqual({
        feedback_threshold_minutes: 30,
        early_arrival_warn_minutes: 180,
        subtract_pause: false,
        running_hours_per_day: 13,
        base_version: null,
      });
    }

    const savedCfg = makeConfig({ is_default: false, rule_version: 2 });
    const resUnchanged = buildConfigUpdate(draftFromConfig(savedCfg), savedCfg);
    expect(resUnchanged.ok).toBe(true);
    if (resUnchanged.ok) {
      expect(resUnchanged.changed).toBe(false);
      expect(resUnchanged.input.base_version).toBe(2);
    }

    const ok24 = buildConfigUpdate(
      { ...draftFromConfig(savedCfg), running_hours_per_day: '24' },
      savedCfg,
    );
    expect(ok24.ok).toBe(true);
    if (ok24.ok) {
      expect(ok24.changed).toBe(true);
      expect(ok24.input.running_hours_per_day).toBe(24);
    }

    const bad2401 = buildConfigUpdate(
      { ...draftFromConfig(savedCfg), running_hours_per_day: '24.01' },
      savedCfg,
    );
    expect(bad2401.ok).toBe(false);
    if (!bad2401.ok) {
      expect(bad2401.errors['running_hours_per_day']).toBeTruthy();
    }
  });

  it('11-F6: mergeLevelDraft and mergeConfigDraft merge field-by-field and detect exact conflicts', () => {
    const oldBase = draftFromLevel(makeLevel());

    // (1) I changed response_hours, other changed tat_hours in SAME branch -> both kept, 0 conflicts
    const mine1: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, response_hours: '2,5' },
    };
    const new1: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, tat_hours: '9' },
    };
    const m1 = mergeLevelDraft(mine1, oldBase, new1);
    expect(m1.conflicts).toHaveLength(0);
    expect(m1.merged.without_part.response_hours).toBe('2,5');
    expect(m1.merged.without_part.tat_hours).toBe('9');

    // (2) I changed hours, other changed name -> both kept, 0 conflicts
    const mine2: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, handling_hours: '4' },
    };
    const new2: LevelDraft = {
      ...oldBase,
      name: 'Mức A đổi tên',
    };
    const m2 = mergeLevelDraft(mine2, oldBase, new2);
    expect(m2.conflicts).toHaveLength(0);
    expect(m2.merged.name).toBe('Mức A đổi tên');
    expect(m2.merged.without_part.handling_hours).toBe('4');

    // (3) Both changed same field differently -> 1 conflict with path, mine, theirs; merged temporarily keeps theirs
    const mine3: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, tat_hours: '7' },
    };
    const new3: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, tat_hours: '10' },
    };
    const m3 = mergeLevelDraft(mine3, oldBase, new3);
    expect(m3.conflicts).toStrictEqual([
      { path: 'without_part.tat_hours', mine: '7', theirs: '10' },
    ]);
    expect(m3.merged.without_part.tat_hours).toBe('10');

    // (4) Both changed same field to equivalent value (1,50 vs 1.5 -> same after normalization) -> 0 conflicts
    const mine4: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, tat_hours: '7,50' },
    };
    const new4: LevelDraft = {
      ...oldBase,
      without_part: { ...oldBase.without_part, tat_hours: '7.5' },
    };
    const m4 = mergeLevelDraft(mine4, oldBase, new4);
    expect(m4.conflicts).toHaveLength(0);

    // (5) Base branch unconfigured, both configured differently
    const unconfBase = draftFromLevel(
      makeLevel({ commitments: { without_part: null, with_part: null } }),
    );
    const mine5: LevelDraft = {
      ...unconfBase,
      without_part: {
        response_hours: '1',
        handling_hours: '2',
        tat_hours: '4',
        early_arrival_warn_minutes: '',
      },
    };
    const new5: LevelDraft = {
      ...unconfBase,
      without_part: {
        response_hours: '1',
        handling_hours: '3',
        tat_hours: '5',
        early_arrival_warn_minutes: '45',
      },
    };
    const m5 = mergeLevelDraft(mine5, unconfBase, new5);
    expect(m5.conflicts).toStrictEqual([
      { path: 'without_part.handling_hours', mine: '2', theirs: '3' },
      { path: 'without_part.tat_hours', mine: '4', theirs: '5' },
    ]);
    expect(m5.merged.without_part.response_hours).toBe('1');
    expect(m5.merged.without_part.early_arrival_warn_minutes).toBe('45');

    // mergeConfigDraft: (1) non-overlapping and (3) conflicting
    const cfgOld: ConfigDraft = draftFromConfig(makeConfig());
    const cfgMine1: ConfigDraft = { ...cfgOld, feedback_threshold_minutes: '45' };
    const cfgNew1: ConfigDraft = { ...cfgOld, running_hours_per_day: '16' };
    const cfgM1 = mergeConfigDraft(cfgMine1, cfgOld, cfgNew1);
    expect(cfgM1.conflicts).toHaveLength(0);
    expect(cfgM1.merged.feedback_threshold_minutes).toBe('45');
    expect(cfgM1.merged.running_hours_per_day).toBe('16');

    const cfgMine3: ConfigDraft = { ...cfgOld, running_hours_per_day: '15' };
    const cfgNew3: ConfigDraft = { ...cfgOld, running_hours_per_day: '18' };
    const cfgM3 = mergeConfigDraft(cfgMine3, cfgOld, cfgNew3);
    expect(cfgM3.conflicts).toStrictEqual([
      { path: 'running_hours_per_day', mine: '15', theirs: '18' },
    ]);
    expect(cfgM3.merged.running_hours_per_day).toBe('18');
  });
});

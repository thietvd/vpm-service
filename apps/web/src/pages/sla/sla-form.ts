import {
  normalizeText,
  type CreateSlaLevelInput,
  type SlaCommitmentDto,
  type SlaCommitmentInput,
  type SlaConfigDto,
  type SlaLevelDto,
  type UpdateSlaConfigInput,
  type UpdateSlaLevelInput,
} from '@vpm/shared';

export type HoursText = string;
export type MinutesText = string;

export interface CommitmentDraft {
  response_hours: HoursText;
  handling_hours: HoursText;
  tat_hours: HoursText;
  early_arrival_warn_minutes: MinutesText;
}

export interface LevelDraft {
  name: string;
  active: boolean;
  without_part: CommitmentDraft;
  with_part: CommitmentDraft;
}

export interface ConfigDraft {
  feedback_threshold_minutes: MinutesText;
  early_arrival_warn_minutes: MinutesText;
  subtract_pause: boolean;
  running_hours_per_day: HoursText;
}

export interface MergeConflict {
  path: string;
  mine: string | null;
  theirs: string | null;
}

export interface MergeResult<D> {
  merged: D;
  conflicts: MergeConflict[];
}

const DECIMAL_RE = /^\d+(?:[.,]\d{1,2})?$/;
const INTEGER_RE = /^\d+$/;
const MAX_COMMITMENT_HOURS = 1000;
const MAX_RUNNING_HOURS = 24;
const MAX_MINUTES = 60_000;
const MAX_NAME_LEN = 200;

export function parseDecimal(raw: string): number | null {
  const trimmed = raw.trim();
  if (!DECIMAL_RE.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed.replace(',', '.'));
  return Number.isFinite(num) ? num : null;
}

function parseMinutesValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!INTEGER_RE.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

function draftFromCommitment(commitment: SlaCommitmentDto | null): CommitmentDraft {
  if (commitment === null) {
    return {
      response_hours: '',
      handling_hours: '',
      tat_hours: '',
      early_arrival_warn_minutes: '',
    };
  }
  return {
    response_hours: String(commitment.response_hours),
    handling_hours: String(commitment.handling_hours),
    tat_hours: String(commitment.tat_hours),
    early_arrival_warn_minutes:
      commitment.early_arrival_warn_minutes === null
        ? ''
        : String(commitment.early_arrival_warn_minutes),
  };
}

export function draftFromLevel(level: SlaLevelDto): LevelDraft {
  return {
    name: level.name,
    active: level.active,
    without_part: draftFromCommitment(level.commitments.without_part),
    with_part: draftFromCommitment(level.commitments.with_part),
  };
}

export function buildLevelCreate(
  name: string,
  active: boolean,
): { ok: true; input: CreateSlaLevelInput } | { ok: false; errors: Record<string, string> } {
  const normalizedName = normalizeText(name);
  if (normalizedName === null) {
    return { ok: false, errors: { name: 'validation.nameRequired' } };
  }
  if (normalizedName.length > MAX_NAME_LEN) {
    return { ok: false, errors: { name: 'validation.nameTooLong' } };
  }
  return { ok: true, input: { name: normalizedName, active } };
}

type BranchKey = 'without_part' | 'with_part';

function validateHoursField(
  raw: string,
  maxHours: number,
  rangeErrorKey: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { ok: false, error: 'validation.hoursRequired' };
  }
  const num = parseDecimal(trimmed);
  if (num === null) {
    return { ok: false, error: 'validation.hoursInvalid' };
  }
  if (num <= 0 || num > maxHours) {
    return { ok: false, error: rangeErrorKey };
  }
  return { ok: true, value: num };
}

function validateMinutesField(
  raw: string,
  required: boolean,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    if (required) {
      return { ok: false, error: 'validation.minutesRequired' };
    }
    return { ok: true, value: null };
  }
  const num = parseMinutesValue(trimmed);
  if (num === null) {
    return { ok: false, error: 'validation.minutesInvalid' };
  }
  if (num < 1 || num > MAX_MINUTES) {
    return { ok: false, error: 'validation.minutesRange' };
  }
  return { ok: true, value: num };
}

function parseBranchDraft(
  branch: BranchKey,
  draft: CommitmentDraft,
  baseCommit: SlaCommitmentDto | null,
  errors: Record<string, string>,
): { kind: 'empty' } | { kind: 'invalid' } | { kind: 'valid'; value: SlaCommitmentInput } {
  const anyFilled =
    draft.response_hours.trim() !== '' ||
    draft.handling_hours.trim() !== '' ||
    draft.tat_hours.trim() !== '' ||
    draft.early_arrival_warn_minutes.trim() !== '';

  if (baseCommit === null && !anyFilled) {
    return { kind: 'empty' };
  }

  let hasError = false;
  const resp = validateHoursField(
    draft.response_hours,
    MAX_COMMITMENT_HOURS,
    'validation.hoursRange',
  );
  if (!resp.ok) {
    errors[`${branch}.response_hours`] = resp.error;
    hasError = true;
  }

  const hand = validateHoursField(
    draft.handling_hours,
    MAX_COMMITMENT_HOURS,
    'validation.hoursRange',
  );
  if (!hand.ok) {
    errors[`${branch}.handling_hours`] = hand.error;
    hasError = true;
  }

  const tat = validateHoursField(draft.tat_hours, MAX_COMMITMENT_HOURS, 'validation.hoursRange');
  if (!tat.ok) {
    errors[`${branch}.tat_hours`] = tat.error;
    hasError = true;
  }

  const warn = validateMinutesField(draft.early_arrival_warn_minutes, false);
  if (!warn.ok) {
    errors[`${branch}.early_arrival_warn_minutes`] = warn.error;
    hasError = true;
  }

  if (hasError || !resp.ok || !hand.ok || !tat.ok || !warn.ok) {
    return { kind: 'invalid' };
  }

  return {
    kind: 'valid',
    value: {
      with_part: branch === 'with_part',
      response_hours: resp.value,
      handling_hours: hand.value,
      tat_hours: tat.value,
      early_arrival_warn_minutes: warn.value,
      base_version: baseCommit ? baseCommit.version : null,
    },
  };
}

function isCommitmentChanged(
  parsed: SlaCommitmentInput,
  baseCommit: SlaCommitmentDto | null,
): boolean {
  if (baseCommit === null) {
    return true;
  }
  return (
    parsed.response_hours !== baseCommit.response_hours ||
    parsed.handling_hours !== baseCommit.handling_hours ||
    parsed.tat_hours !== baseCommit.tat_hours ||
    parsed.early_arrival_warn_minutes !== baseCommit.early_arrival_warn_minutes
  );
}

export function buildLevelUpdate(
  draft: LevelDraft,
  base: SlaLevelDto,
):
  | { ok: true; input: UpdateSlaLevelInput; changed: boolean }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  const normalizedName = normalizeText(draft.name);
  if (normalizedName === null) {
    errors['name'] = 'validation.nameRequired';
  } else if (normalizedName.length > MAX_NAME_LEN) {
    errors['name'] = 'validation.nameTooLong';
  }

  const withoutParsed = parseBranchDraft(
    'without_part',
    draft.without_part,
    base.commitments.without_part,
    errors,
  );
  const withParsed = parseBranchDraft(
    'with_part',
    draft.with_part,
    base.commitments.with_part,
    errors,
  );

  if (Object.keys(errors).length > 0 || normalizedName === null) {
    return { ok: false, errors };
  }

  const input: UpdateSlaLevelInput = {};
  const baseNormalizedName = normalizeText(base.name) ?? base.name;
  if (normalizedName !== baseNormalizedName) {
    input.name = normalizedName;
  }
  if (draft.active !== base.active) {
    input.active = draft.active;
  }

  const commitments: SlaCommitmentInput[] = [];
  if (
    withoutParsed.kind === 'valid' &&
    isCommitmentChanged(withoutParsed.value, base.commitments.without_part)
  ) {
    commitments.push(withoutParsed.value);
  }
  if (
    withParsed.kind === 'valid' &&
    isCommitmentChanged(withParsed.value, base.commitments.with_part)
  ) {
    commitments.push(withParsed.value);
  }
  if (commitments.length > 0) {
    input.commitments = commitments;
  }

  const changed = Object.keys(input).length > 0;
  return { ok: true, input, changed };
}

export function draftFromConfig(config: SlaConfigDto): ConfigDraft {
  return {
    feedback_threshold_minutes: String(config.feedback_threshold_minutes),
    early_arrival_warn_minutes: String(config.early_arrival_warn_minutes),
    subtract_pause: config.subtract_pause,
    running_hours_per_day: String(config.running_hours_per_day),
  };
}

export function buildConfigUpdate(
  draft: ConfigDraft,
  base: SlaConfigDto,
):
  | { ok: true; input: UpdateSlaConfigInput; changed: boolean }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};

  const feedback = validateMinutesField(draft.feedback_threshold_minutes, true);
  if (!feedback.ok) {
    errors['feedback_threshold_minutes'] = feedback.error;
  }

  const warn = validateMinutesField(draft.early_arrival_warn_minutes, true);
  if (!warn.ok) {
    errors['early_arrival_warn_minutes'] = warn.error;
  }

  const running = validateHoursField(
    draft.running_hours_per_day,
    MAX_RUNNING_HOURS,
    'validation.runningHoursRange',
  );
  if (!running.ok) {
    errors['running_hours_per_day'] = running.error;
  }

  if (
    Object.keys(errors).length > 0 ||
    !feedback.ok ||
    feedback.value === null ||
    !warn.ok ||
    warn.value === null ||
    !running.ok
  ) {
    return { ok: false, errors };
  }

  const input: UpdateSlaConfigInput = {
    feedback_threshold_minutes: feedback.value,
    early_arrival_warn_minutes: warn.value,
    subtract_pause: draft.subtract_pause,
    running_hours_per_day: running.value,
    base_version: base.rule_version,
  };

  const fieldsDiffer =
    input.feedback_threshold_minutes !== base.feedback_threshold_minutes ||
    input.early_arrival_warn_minutes !== base.early_arrival_warn_minutes ||
    input.subtract_pause !== base.subtract_pause ||
    input.running_hours_per_day !== base.running_hours_per_day;

  const changed = base.is_default || fieldsDiffer;
  return { ok: true, input, changed };
}

// --- Normalized comparisons & 3-way merge ---

function sameNormalizedName(a: string, b: string): boolean {
  return (normalizeText(a) ?? '') === (normalizeText(b) ?? '');
}

function normalizedHoursKey(raw: string): number | string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return '';
  }
  const num = parseDecimal(trimmed);
  return num !== null ? num : trimmed;
}

function sameHoursText(a: string, b: string): boolean {
  return normalizedHoursKey(a) === normalizedHoursKey(b);
}

function normalizedMinutesKey(raw: string): number | null | string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return null;
  }
  const num = parseMinutesValue(trimmed);
  return num !== null ? num : trimmed;
}

function sameMinutesText(a: string, b: string): boolean {
  return normalizedMinutesKey(a) === normalizedMinutesKey(b);
}

function mergeField<T>(
  path: string,
  mine: T,
  oldVal: T,
  newVal: T,
  equals: (a: T, b: T) => boolean,
  toDisplay: (v: T) => string,
  conflicts: MergeConflict[],
): T {
  const mineChanged = !equals(mine, oldVal);
  if (!mineChanged) {
    return newVal;
  }
  const newChanged = !equals(newVal, oldVal);
  if (!newChanged || equals(mine, newVal)) {
    return mine;
  }
  conflicts.push({
    path,
    mine: toDisplay(mine),
    theirs: toDisplay(newVal),
  });
  return newVal;
}

function mergeCommitmentBranch(
  branch: BranchKey,
  mine: CommitmentDraft,
  oldBase: CommitmentDraft,
  newBase: CommitmentDraft,
  conflicts: MergeConflict[],
): CommitmentDraft {
  const trimText = (s: string) => s.trim();
  return {
    response_hours: mergeField(
      `${branch}.response_hours`,
      mine.response_hours,
      oldBase.response_hours,
      newBase.response_hours,
      sameHoursText,
      trimText,
      conflicts,
    ),
    handling_hours: mergeField(
      `${branch}.handling_hours`,
      mine.handling_hours,
      oldBase.handling_hours,
      newBase.handling_hours,
      sameHoursText,
      trimText,
      conflicts,
    ),
    tat_hours: mergeField(
      `${branch}.tat_hours`,
      mine.tat_hours,
      oldBase.tat_hours,
      newBase.tat_hours,
      sameHoursText,
      trimText,
      conflicts,
    ),
    early_arrival_warn_minutes: mergeField(
      `${branch}.early_arrival_warn_minutes`,
      mine.early_arrival_warn_minutes,
      oldBase.early_arrival_warn_minutes,
      newBase.early_arrival_warn_minutes,
      sameMinutesText,
      trimText,
      conflicts,
    ),
  };
}

export function mergeLevelDraft(
  mine: LevelDraft,
  oldBase: LevelDraft,
  newBase: LevelDraft,
): MergeResult<LevelDraft> {
  const conflicts: MergeConflict[] = [];
  const trimText = (s: string) => s.trim();
  const boolText = (b: boolean) => String(b);

  const merged: LevelDraft = {
    name: mergeField(
      'name',
      mine.name,
      oldBase.name,
      newBase.name,
      sameNormalizedName,
      trimText,
      conflicts,
    ),
    active: mergeField(
      'active',
      mine.active,
      oldBase.active,
      newBase.active,
      (a, b) => a === b,
      boolText,
      conflicts,
    ),
    without_part: mergeCommitmentBranch(
      'without_part',
      mine.without_part,
      oldBase.without_part,
      newBase.without_part,
      conflicts,
    ),
    with_part: mergeCommitmentBranch(
      'with_part',
      mine.with_part,
      oldBase.with_part,
      newBase.with_part,
      conflicts,
    ),
  };

  return { merged, conflicts };
}

export function mergeConfigDraft(
  mine: ConfigDraft,
  oldBase: ConfigDraft,
  newBase: ConfigDraft,
): MergeResult<ConfigDraft> {
  const conflicts: MergeConflict[] = [];
  const trimText = (s: string) => s.trim();
  const boolText = (b: boolean) => String(b);

  const merged: ConfigDraft = {
    feedback_threshold_minutes: mergeField(
      'feedback_threshold_minutes',
      mine.feedback_threshold_minutes,
      oldBase.feedback_threshold_minutes,
      newBase.feedback_threshold_minutes,
      sameMinutesText,
      trimText,
      conflicts,
    ),
    early_arrival_warn_minutes: mergeField(
      'early_arrival_warn_minutes',
      mine.early_arrival_warn_minutes,
      oldBase.early_arrival_warn_minutes,
      newBase.early_arrival_warn_minutes,
      sameMinutesText,
      trimText,
      conflicts,
    ),
    subtract_pause: mergeField(
      'subtract_pause',
      mine.subtract_pause,
      oldBase.subtract_pause,
      newBase.subtract_pause,
      (a, b) => a === b,
      boolText,
      conflicts,
    ),
    running_hours_per_day: mergeField(
      'running_hours_per_day',
      mine.running_hours_per_day,
      oldBase.running_hours_per_day,
      newBase.running_hours_per_day,
      sameHoursText,
      trimText,
      conflicts,
    ),
  };

  return { merged, conflicts };
}

export function isConfigDraftDirty(draft: ConfigDraft, base: SlaConfigDto): boolean {
  const baseDraft = draftFromConfig(base);
  return (
    !sameMinutesText(draft.feedback_threshold_minutes, baseDraft.feedback_threshold_minutes) ||
    !sameMinutesText(draft.early_arrival_warn_minutes, baseDraft.early_arrival_warn_minutes) ||
    draft.subtract_pause !== baseDraft.subtract_pause ||
    !sameHoursText(draft.running_hours_per_day, baseDraft.running_hours_per_day)
  );
}

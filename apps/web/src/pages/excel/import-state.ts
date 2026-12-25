import { ApiRequestError, type ImportKind } from '@vpm/api-client';
import type { ExcelImportMode, ImportResult } from '@vpm/shared';
import type { ImportRequest } from '../../queries/excel';
import { checkImportFile, type ImportFileProblem } from './import-file';

export type ImportPhase = 'idle' | 'checking' | 'checked' | 'importing' | 'imported';

export type ImportFailure =
  | { step: 'read' }
  | { step: 'busy' }
  | { step: 'check'; error: unknown }
  | { step: 'commit'; error: unknown; unknownOutcome: boolean };

export interface ImportState {
  kind: ImportKind;
  mode: ExcelImportMode;
  createMissingBranches: boolean;
  file: File | null;
  fileProblem: ImportFileProblem | null;
  phase: ImportPhase;
  /** Chỉ khác null ở `checked` và `importing`. */
  request: ImportRequest | null;
  /** Chỉ khác null ở `checked`, `importing`, `imported`. */
  result: ImportResult | null;
  failure: ImportFailure | null;
}

export type ImportAction =
  | { type: 'kindChanged'; kind: ImportKind }
  | { type: 'modeChanged'; mode: ExcelImportMode }
  | { type: 'createBranchesChanged'; value: boolean }
  | { type: 'fileChanged'; file: File | null }
  | { type: 'checkStarted' }
  | { type: 'checkSucceeded'; request: ImportRequest; result: ImportResult }
  | { type: 'checkFailed'; failure: Extract<ImportFailure, { step: 'read' | 'check' }> }
  | { type: 'checkDropped' }
  | { type: 'importStarted' }
  | { type: 'importSucceeded'; result: ImportResult }
  | { type: 'importFailed'; error: unknown; unknownOutcome: boolean }
  | { type: 'importDropped'; busy: boolean };

export const INITIAL_IMPORT_STATE: ImportState = {
  kind: 'equipment',
  mode: 'ALL_OR_NOTHING',
  createMissingBranches: false,
  file: null,
  fileProblem: null,
  phase: 'idle',
  request: null,
  result: null,
  failure: null,
};

export type CommitBlock = 'noRows' | 'noValidRows' | 'hasErrors';

/** Lý do khóa nút nhập thật. Ngoài `checked` thì nút không hiện, nên không có lý do. */
export function commitBlockOf(state: ImportState): CommitBlock | null {
  const { phase, mode, result } = state;
  if (phase !== 'checked' || result === null) {
    return null;
  }
  if (result.total_rows === 0) {
    return 'noRows';
  }
  if (mode === 'ALL_OR_NOTHING' && result.errors.length > 0) {
    return 'hasErrors';
  }
  return result.valid_rows === 0 ? 'noValidRows' : null;
}

function isRunning(state: ImportState): boolean {
  return state.phase === 'checking' || state.phase === 'importing';
}

export function canCheck(state: ImportState): boolean {
  return state.file !== null && state.fileProblem === null && !isRunning(state);
}

/** Kết quả chỉ đúng với các ô đã gửi, nên đổi ô nào cũng phải chạy thử lại. */
const CLEARED = { phase: 'idle', request: null, result: null, failure: null } as const;

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  switch (action.type) {
    case 'kindChanged':
      if (isRunning(state) || action.kind === state.kind) {
        return state;
      }
      return {
        ...state,
        ...CLEARED,
        kind: action.kind,
        createMissingBranches: false,
        file: null,
        fileProblem: null,
      };
    case 'modeChanged':
      return isRunning(state) ? state : { ...state, ...CLEARED, mode: action.mode };
    case 'createBranchesChanged':
      return isRunning(state)
        ? state
        : { ...state, ...CLEARED, createMissingBranches: action.value };
    case 'fileChanged':
      return isRunning(state)
        ? state
        : {
            ...state,
            ...CLEARED,
            file: action.file,
            fileProblem: action.file === null ? null : checkImportFile(action.file),
          };
    case 'checkStarted':
      return canCheck(state) ? { ...state, ...CLEARED, phase: 'checking' } : state;
    case 'checkSucceeded':
      return {
        ...state,
        phase: 'checked',
        request: action.request,
        result: action.result,
        failure: null,
      };
    case 'checkFailed':
      return { ...state, ...CLEARED, failure: action.failure };
    case 'checkDropped':
      return { ...state, ...CLEARED };
    case 'importStarted':
      return state.phase === 'checked' && commitBlockOf(state) === null
        ? { ...state, phase: 'importing', failure: null }
        : state;
    case 'importSucceeded':
      return { ...state, ...CLEARED, phase: 'imported', result: action.result };
    case 'importFailed': {
      const failure: ImportFailure = {
        step: 'commit',
        error: action.error,
        unknownOutcome: action.unknownOutcome,
      };
      // 429 là chưa ghi gì và gửi lại được, nên giữ lượt đã chạy thử.
      return action.error instanceof ApiRequestError && action.error.status === 429
        ? { ...state, phase: 'checked', failure }
        : { ...state, ...CLEARED, failure };
    }
    case 'importDropped':
      return { ...state, phase: 'checked', failure: action.busy ? { step: 'busy' } : null };
  }
}

export type ImportOutcome = 'nothing' | 'partial' | 'complete';

/** Xét theo số dòng đã ghi: máy chủ có thể trả 200 mà không ghi dòng nào. */
export function outcomeOf(result: ImportResult): ImportOutcome {
  if (result.imported_rows === 0) {
    return 'nothing';
  }
  return result.errors.length > 0 ? 'partial' : 'complete';
}

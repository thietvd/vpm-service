import { ApiRequestError } from '@vpm/api-client';
import type { ImportErrorItem, ImportResult, ImportWarningItem } from '@vpm/shared';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import type { ImportRequest } from '../../queries/excel';
import {
  canCheck,
  commitBlockOf,
  importReducer,
  INITIAL_IMPORT_STATE,
  outcomeOf,
  type CommitBlock,
  type ImportAction,
  type ImportState,
} from './import-state';

const FILE = new File(['x'], 'tep-mau.xlsx');
/** Cùng tên với `FILE` nhưng là lượt chọn khác. */
const SAME_NAME = new File(['y'], 'tep-mau.xlsx');
const ERROR_ROW: ImportErrorItem = {
  row: 3,
  column: 'serial_no',
  code: 'CELL_MUST_BE_TEXT',
  message: '',
};
const WARNING_ROW: ImportWarningItem = {
  row: 4,
  column: 'branch_address',
  code: 'BRANCH_VALUE_MISMATCH',
  message: '',
};
const REQUEST: ImportRequest = {
  kind: 'equipment',
  file: FILE,
  fileName: 'tep-mau.xlsx',
  mode: 'VALID_ONLY',
  createMissingBranches: true,
};

const makeResult = (overrides: Partial<ImportResult> = {}): ImportResult => ({
  total_rows: 2,
  valid_rows: 2,
  imported_rows: 0,
  created: 0,
  updated: 0,
  branches_created: [],
  errors: [],
  warnings: [],
  ...overrides,
});
const RESULT = makeResult();

const IDLE: ImportState = {
  kind: 'equipment',
  mode: 'VALID_ONLY',
  createMissingBranches: true,
  file: FILE,
  fileProblem: null,
  phase: 'idle',
  request: null,
  result: null,
  failure: null,
};
const CHECKING: ImportState = { ...IDLE, phase: 'checking' };
const CHECKED: ImportState = { ...IDLE, phase: 'checked', request: REQUEST, result: RESULT };
const IMPORTING: ImportState = { ...CHECKED, phase: 'importing' };
const IMPORTED: ImportState = { ...IDLE, phase: 'imported', result: RESULT };

type ChangeAction = Extract<
  ImportAction,
  { type: 'kindChanged' | 'modeChanged' | 'createBranchesChanged' | 'fileChanged' }
>;
const CHANGES: ChangeAction[] = [
  { type: 'kindChanged', kind: 'modules' },
  { type: 'modeChanged', mode: 'ALL_OR_NOTHING' },
  { type: 'createBranchesChanged', value: false },
  { type: 'fileChanged', file: SAME_NAME },
];

const isCleared = (state: ImportState) =>
  state.request === null && state.result === null && state.failure === null;

describe('importReducer: đổi lựa chọn', () => {
  const from: [string, ImportState][] = [
    ['checked', { ...CHECKED, failure: { step: 'busy' } }],
    ['imported', { ...IMPORTED, failure: { step: 'busy' } }],
  ];
  it.each(
    from.flatMap(([phase, state]) =>
      CHANGES.map((action) => ({ phase, state, action, type: action.type })),
    ),
  )('14-R1: $type ở $phase thì xóa kết quả và về idle', ({ state, action }) => {
    const next = importReducer(state, action);
    expectSafe(isCleared(next), 'Phải xóa request, result, failure');
    expectSafe(next.phase === 'idle', 'Phải về idle');
  });

  it('14-R1: [Ca thêm] mỗi lệnh đổi đúng ô của mình, giữ các ô khác', () => {
    const mode = importReducer(CHECKED, { type: 'modeChanged', mode: 'ALL_OR_NOTHING' });
    expectSafe(
      mode.mode === 'ALL_OR_NOTHING' && mode.file === FILE && mode.createMissingBranches,
      'Đổi chế độ phải giữ tệp và tùy chọn chi nhánh',
    );
    const branches = importReducer(CHECKED, { type: 'createBranchesChanged', value: false });
    expectSafe(
      !branches.createMissingBranches && branches.file === FILE && branches.mode === 'VALID_ONLY',
      'Đổi tùy chọn chi nhánh phải giữ tệp và chế độ',
    );
    const file = importReducer(CHECKED, { type: 'fileChanged', file: SAME_NAME });
    expectSafe(
      file.file === SAME_NAME && file.mode === 'VALID_ONLY' && file.createMissingBranches,
      'Đổi tệp phải nhận tệp mới cùng tên và giữ các lựa chọn',
    );
  });

  it('14-R1: [Ca thêm] chọn tệp sai thì có lỗi tại ô, bỏ tệp thì hết lỗi', () => {
    const wrong = importReducer(IDLE, { type: 'fileChanged', file: new File(['x'], 'a.csv') });
    expectSafe(wrong.fileProblem === 'extension', 'Phải báo sai đuôi tệp');
    const cleared = importReducer(wrong, { type: 'fileChanged', file: null });
    expectSafe(cleared.file === null && cleared.fileProblem === null, 'Bỏ tệp phải hết lỗi');
  });

  it.each(
    [CHECKING, IMPORTING].flatMap((state) =>
      CHANGES.map((action) => ({ phase: state.phase, state, action, type: action.type })),
    ),
  )('14-R2: $type ở $phase thì trả đúng đối tượng cũ', ({ state, action }) => {
    expectSafe(importReducer(state, action) === state, 'Đang chạy thì không được đổi gì');
  });

  it('14-R3: đổi loại thì bỏ tệp, tắt tạo chi nhánh, giữ chế độ', () => {
    const next = importReducer(
      { ...IDLE, fileProblem: 'extension' },
      { type: 'kindChanged', kind: 'contacts' },
    );
    expectSafe(next.kind === 'contacts', 'Phải đổi loại');
    expectSafe(next.file === null && next.fileProblem === null, 'Phải bỏ tệp và lỗi tệp');
    expectSafe(!next.createMissingBranches, 'Phải tắt tạo chi nhánh');
    expectSafe(next.mode === 'VALID_ONLY', 'Phải giữ chế độ đang chọn');
  });

  it('14-R3: chọn lại đúng loại đang chọn thì không đổi gì', () => {
    const next = importReducer(CHECKED, { type: 'kindChanged', kind: 'equipment' });
    expectSafe(next === CHECKED, 'Phải trả đúng đối tượng cũ');
  });
});

describe('commitBlockOf', () => {
  it.each<[string, ImportState['mode'], Partial<ImportResult>, CommitBlock | null]>([
    ['0 dòng', 'ALL_OR_NOTHING', { total_rows: 0, valid_rows: 0 }, 'noRows'],
    [
      'ALL_OR_NOTHING có lỗi',
      'ALL_OR_NOTHING',
      { valid_rows: 1, errors: [ERROR_ROW] },
      'hasErrors',
    ],
    [
      'ALL_OR_NOTHING mọi dòng lỗi',
      'ALL_OR_NOTHING',
      { valid_rows: 0, errors: [ERROR_ROW] },
      'hasErrors',
    ],
    [
      'VALID_ONLY có lỗi, còn dòng đúng',
      'VALID_ONLY',
      { valid_rows: 1, errors: [ERROR_ROW] },
      null,
    ],
    [
      'VALID_ONLY không còn dòng đúng',
      'VALID_ONLY',
      { valid_rows: 0, errors: [ERROR_ROW] },
      'noValidRows',
    ],
    ['chỉ có cảnh báo', 'ALL_OR_NOTHING', { warnings: [WARNING_ROW] }, null],
  ])('14-R4: %s', (_name, mode, overrides, expected) => {
    const state = { ...CHECKED, mode, result: makeResult(overrides) };
    expectSafe(commitBlockOf(state) === expected, 'Lý do chặn phải đúng');
  });

  it('14-R4: [Ca thêm] ngoài checked thì không có lý do chặn', () => {
    const result = makeResult({ total_rows: 0, valid_rows: 0 });
    expectSafe(commitBlockOf({ ...IMPORTED, result }) === null, 'Nút không hiện thì không chặn');
  });
});

describe('importReducer: chạy thử và nhập thật', () => {
  const fail = (error: unknown, unknownOutcome = false) =>
    importReducer(IMPORTING, { type: 'importFailed', error, unknownOutcome });

  it('14-R5: 429 thì về checked, giữ request và result để bấm lại', () => {
    const error = new ApiRequestError(429, 'RATE_LIMITED', '');
    const next = fail(error);
    expectSafe(next.request === REQUEST && next.result === RESULT, 'Phải giữ request và result');
    expectSafe(next.phase === 'checked', 'Phải về checked');
    expectSafe(
      next.failure?.step === 'commit' && next.failure.error === error,
      'Phải đặt lỗi của lượt nhập',
    );
  });

  it.each<[string, unknown, boolean]>([
    ['403', new ApiRequestError(403, 'FORBIDDEN', ''), false],
    ['400', new ApiRequestError(400, 'VALIDATION_FAILED', ''), false],
    ['413', new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', ''), false],
    ['500', new ApiRequestError(500, 'INTERNAL_ERROR', ''), true],
    ['mất mạng', new TypeError('x'), true],
  ])('14-R5: %s thì về idle, xóa request và result', (_name, error, unknownOutcome) => {
    const next = fail(error, unknownOutcome);
    expectSafe(next.request === null && next.result === null, 'Phải xóa request và result');
    expectSafe(next.phase === 'idle', 'Phải về idle');
    expectSafe(
      next.failure?.step === 'commit' &&
        next.failure.error === error &&
        next.failure.unknownOutcome === unknownOutcome,
      'Phải đặt lỗi của lượt nhập',
    );
    expectSafe(next.file === FILE && next.mode === 'VALID_ONLY', 'Phải giữ tệp và chế độ');
  });

  it('14-R5: [Ca thêm] chạy thử: bắt đầu thì xóa kết quả cũ, xong thì có request và result', () => {
    const started = importReducer(
      { ...CHECKED, failure: { step: 'busy' } },
      { type: 'checkStarted' },
    );
    expectSafe(started.phase === 'checking' && isCleared(started), 'Phải xóa kết quả cũ');
    const done = importReducer(CHECKING, {
      type: 'checkSucceeded',
      request: REQUEST,
      result: RESULT,
    });
    expectSafe(
      done.phase === 'checked' && done.request === REQUEST && done.result === RESULT,
      'Phải giữ request và result của lượt',
    );
  });

  it.each<[string, ImportState]>([
    ['chưa có tệp', { ...IDLE, file: null }],
    ['tệp sai', { ...IDLE, fileProblem: 'size' }],
    ['đang chạy thử', CHECKING],
    ['đang nhập thật', IMPORTING],
  ])('14-R5: [Ca thêm] %s thì không chạy thử được', (_name, state) => {
    expectSafe(!canCheck(state), 'Không được cho chạy thử');
    expectSafe(importReducer(state, { type: 'checkStarted' }) === state, 'Không được đổi gì');
  });

  it.each([IDLE, CHECKED, IMPORTED])(
    '14-R5: [Ca thêm] có tệp hợp lệ ở $phase thì chạy thử được',
    (state) => {
      expectSafe(canCheck(state), 'Phải cho chạy thử');
    },
  );

  it('14-R5: [Ca thêm] chạy thử lỗi thì về idle kèm lỗi, bị bỏ thì về idle không kèm lỗi', () => {
    const failed = importReducer(CHECKING, { type: 'checkFailed', failure: { step: 'read' } });
    expectSafe(failed.phase === 'idle' && failed.failure?.step === 'read', 'Phải có lỗi đọc tệp');
    const dropped = importReducer(CHECKING, { type: 'checkDropped' });
    expectSafe(dropped.phase === 'idle' && isCleared(dropped), 'Bị bỏ thì không được báo gì');
  });

  it('14-R5: [Ca thêm] nhập thật chỉ bắt đầu từ checked không bị chặn, và xóa lỗi cũ', () => {
    const started = importReducer(
      { ...CHECKED, failure: { step: 'busy' } },
      { type: 'importStarted' },
    );
    expectSafe(started.phase === 'importing' && started.failure === null, 'Phải bắt đầu nhập');
    expectSafe(started.request === REQUEST && started.result === RESULT, 'Phải giữ request');
    const blocked = { ...CHECKED, result: makeResult({ total_rows: 0, valid_rows: 0 }) };
    for (const state of [IDLE, IMPORTED, blocked]) {
      expectSafe(importReducer(state, { type: 'importStarted' }) === state, 'Không được bắt đầu');
    }
  });

  it('14-R5: [Ca thêm] nhập xong thì thay result, xóa request', () => {
    const result = makeResult({ imported_rows: 2, created: 2 });
    const next = importReducer(IMPORTING, { type: 'importSucceeded', result });
    expectSafe(next.phase === 'imported', 'Phải sang imported');
    expectSafe(next.result === result && next.request === null, 'Phải dùng kết quả nhập thật');
  });

  it.each([true, false])(
    '14-R5: [Ca thêm] chưa gửi được gì (bận: %s) thì về checked, giữ request và result',
    (busy) => {
      const next = importReducer(IMPORTING, { type: 'importDropped', busy });
      expectSafe(next.phase === 'checked', 'Phải về checked');
      expectSafe(next.request === REQUEST && next.result === RESULT, 'Phải giữ request và result');
      expectSafe((next.failure?.step === 'busy') === busy, 'Chỉ báo khi khóa ghi đang bận');
    },
  );
});

describe('outcomeOf', () => {
  it.each([
    ['0 dòng được ghi dù có dòng đúng', { valid_rows: 5, imported_rows: 0 }, 'nothing'],
    [
      '0 dòng được ghi và có lỗi',
      { valid_rows: 5, imported_rows: 0, errors: [ERROR_ROW] },
      'nothing',
    ],
    ['còn dòng lỗi', { valid_rows: 1, imported_rows: 1, errors: [ERROR_ROW] }, 'partial'],
    ['chỉ có cảnh báo', { imported_rows: 2, warnings: [WARNING_ROW] }, 'complete'],
  ])('14-R6: %s', (_name, overrides, expected) => {
    expectSafe(outcomeOf(makeResult(overrides)) === expected, 'Kết luận phải đúng');
  });
});

describe('INITIAL_IMPORT_STATE', () => {
  it('14-R3: [Ca thêm] mặc định là thiết bị, dừng khi có lỗi, không tạo chi nhánh', () => {
    expectSafe(
      INITIAL_IMPORT_STATE.kind === 'equipment' &&
        INITIAL_IMPORT_STATE.mode === 'ALL_OR_NOTHING' &&
        !INITIAL_IMPORT_STATE.createMissingBranches,
      'Lựa chọn mặc định phải đúng',
    );
  });
});

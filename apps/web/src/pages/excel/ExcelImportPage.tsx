import { Box, Button, Stack, Text, Title } from '@mantine/core';
import { downloadImportTemplate, type ImportKind } from '@vpm/api-client';
import type { TFunction } from 'i18next';
import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { http } from '../../api/http';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { useBlobDownload } from '../../queries/blob-download';
import {
  isUnknownImportOutcome,
  useEquipmentImport,
  type ImportRequest,
} from '../../queries/excel';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { useReturnFocus } from '../sla/useReturnFocus';
import { describeImportError } from './import-errors';
import { snapshotImportFile } from './import-file';
import {
  canCheck,
  commitBlockOf,
  importReducer,
  INITIAL_IMPORT_STATE,
  type ImportFailure,
} from './import-state';
import { ImportConfirmModal } from './ImportConfirmModal';
import { ImportOptionsForm } from './ImportOptionsForm';
import { ImportResultPanel } from './ImportResultPanel';

/** Chừa chỗ cho đầu trang cố định. */
const SCROLL_TARGET_STYLE = {
  scrollMarginTop: `calc(${tokens.components.header.height} + ${tokens.spacing.md})`,
};

/** jsdom không có `scrollIntoView`. */
function scrollToTop(element: HTMLElement | null): void {
  if (element !== null && 'scrollIntoView' in element) {
    element.scrollIntoView({ block: 'start' });
  }
}

function describeFailure(t: TFunction, failure: ImportFailure, kind: ImportKind): string {
  switch (failure.step) {
    case 'read':
      return t('excel:errors.read');
    case 'busy':
      return t('excel:errors.previousBusy');
    case 'check':
    case 'commit':
      return describeImportError(t, failure.error, { kind, step: failure.step });
  }
}

export function ExcelImportPage() {
  const { t } = useTranslation(['excel', 'errors']);
  const navigate = useNavigate();
  const { can } = useSession();
  const { scopeGenAtRender, syncState, dryRun, commit, acknowledge } = useEquipmentImport();
  const { isDownloading, download } = useBlobDownload('equipment.manage');

  const [state, dispatch] = useReducer(importReducer, INITIAL_IMPORT_STATE);
  const { phase, result } = state;
  // Giữ lỗi gốc, dịch lúc dựng để câu đổi theo ngôn ngữ.
  const [templateError, setTemplateError] = useState<unknown>(null);
  /** Mã lượt mở hộp xác nhận, `null` là không mở. */
  const [confirmSeq, setConfirmSeq] = useState<number | null>(null);
  const confirmCounterRef = useRef(0);
  /** Lượt chạy đang hiện kết quả. */
  const [runSeq, setRunSeq] = useState(0);

  // `phase` chỉ đổi ở lần dựng sau, nên bấm hai lần liền phải chặn bằng ref.
  const runningRef = useRef(false);
  const mountedRef = useRef(false);
  const checkControllerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      checkControllerRef.current?.abort();
    };
  }, []);

  const headingRef = useRef<HTMLHeadingElement>(null);
  useReturnFocus(confirmSeq, headingRef);

  // Kết quả nằm dưới nút Chạy thử, lỗi nằm trên danh sách dài: ở điện thoại cả hai dễ ngoài tầm nhìn.
  // Chạy sau `useReturnFocus`, vốn đặt tiêu điểm mà không cuộn.
  const resultRef = useRef<HTMLDivElement>(null);
  const failureRef = useRef<HTMLDivElement>(null);
  const { failure } = state;
  useEffect(() => {
    if (runSeq > 0) {
      scrollToTop(resultRef.current);
    }
  }, [runSeq]);
  useEffect(() => {
    if (failure !== null) {
      scrollToTop(failureRef.current);
    }
  }, [failure]);

  // Đi trong ứng dụng thì không chặn: lệnh vẫn chạy ở máy chủ và lần mở sau có lời báo.
  useEffect(() => {
    if (phase !== 'importing') {
      return;
    }
    const askBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', askBeforeUnload);
    return () => window.removeEventListener('beforeunload', askBeforeUnload);
  }, [phase]);

  const isLocked = phase === 'checking' || phase === 'importing' || syncState.phase !== 'idle';

  const handleCheck = async () => {
    const { kind, mode, createMissingBranches, file } = state;
    if (runningRef.current || isLocked || !canCheck(state) || file === null) {
      return;
    }
    runningRef.current = true;
    const expectedScope = scopeGenAtRender;
    const controller = new AbortController();
    checkControllerRef.current = controller;
    dispatch({ type: 'checkStarted' });

    let copy: File;
    try {
      copy = await snapshotImportFile(file);
    } catch {
      runningRef.current = false;
      dispatch({ type: 'checkFailed', failure: { step: 'read' } });
      return;
    }
    const request: ImportRequest = {
      kind,
      file: copy,
      fileName: copy.name,
      mode,
      createMissingBranches,
    };
    const outcome = await dryRun({ request, expectedScope, signal: controller.signal });
    runningRef.current = false;
    switch (outcome.status) {
      case 'succeeded':
        setRunSeq((prev) => prev + 1);
        dispatch({ type: 'checkSucceeded', request, result: outcome.data });
        return;
      case 'error':
        dispatch({ type: 'checkFailed', failure: { step: 'check', error: outcome.error } });
        return;
      case 'stale':
        dispatch({ type: 'checkDropped' });
    }
  };

  const openConfirm = () => {
    confirmCounterRef.current += 1;
    setConfirmSeq(confirmCounterRef.current);
  };

  const handleConfirm = async () => {
    // Đúng lượt đã chạy thử, không dựng lại từ các ô.
    const { request } = state;
    if (runningRef.current || request === null) {
      return;
    }
    // Lượt khác đang giữ khóa: lời báo nằm sau hộp, nên đóng hộp và báo như khi máy bận.
    if (syncState.phase !== 'idle') {
      setConfirmSeq(null);
      dispatch({ type: 'importDropped', busy: true });
      return;
    }
    runningRef.current = true;
    const expectedScope = scopeGenAtRender;
    dispatch({ type: 'importStarted' });
    const outcome = await commit({ request, expectedScope });
    runningRef.current = false;
    // Đã rời màn thì để nguyên khóa, lần mở sau còn báo.
    if (!mountedRef.current) {
      return;
    }
    setConfirmSeq(null);
    switch (outcome.status) {
      case 'succeeded':
        acknowledge(expectedScope);
        setRunSeq((prev) => prev + 1);
        dispatch({ type: 'importSucceeded', result: outcome.data });
        return;
      case 'error': {
        const unknownOutcome = isUnknownImportOutcome(outcome.error);
        if (unknownOutcome) {
          acknowledge(expectedScope);
        }
        dispatch({ type: 'importFailed', error: outcome.error, unknownOutcome });
        return;
      }
      case 'busy':
        // Khóa lúc này là của lượt khác, nên không xác nhận thay.
        dispatch({ type: 'importDropped', busy: true });
        return;
      case 'stale':
      case 'session_refresh_failed':
        dispatch({ type: 'importDropped', busy: false });
    }
  };

  const downloadTemplate = async () => {
    const { kind } = state;
    setTemplateError(null);
    const outcome = await download({
      request: (signal) => downloadImportTemplate(http, kind, signal),
      fileName: `vpm-${kind}-template.xlsx`,
    });
    if (outcome.status === 'error') {
      setTemplateError(outcome.error);
    }
  };

  const commitBlock = commitBlockOf(state);
  const blockReasonId = useId();
  const previousNoticeId = useId();
  const hasPreviousNotice =
    phase !== 'importing' &&
    (syncState.phase === 'writing' || syncState.phase === 'awaiting_reload');

  return (
    <Stack gap="lg">
      <Stack gap={4}>
        <Title order={1} ref={headingRef} tabIndex={-1}>
          {t('excel:title')}
        </Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('excel:subtitle')}
        </Text>
      </Stack>

      {phase !== 'importing' && syncState.phase === 'writing' ? (
        <Box id={previousNoticeId} data-testid="import-previous">
          <AdminAlert variant="warning">{t('excel:previous.running')}</AdminAlert>
        </Box>
      ) : null}
      {phase !== 'importing' && syncState.phase === 'awaiting_reload' ? (
        <Box id={previousNoticeId} data-testid="import-previous">
          <AdminAlert
            variant="warning"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => acknowledge(scopeGenAtRender)}
              >
                {t('excel:previous.acknowledge')}
              </Button>
            }
          >
            {t('excel:previous.done')}
          </AdminAlert>
        </Box>
      ) : null}

      <ImportOptionsForm
        state={state}
        locked={isLocked}
        lockReasonId={hasPreviousNotice ? previousNoticeId : undefined}
        canCreateBranches={can('customer.manage')}
        canViewSensitive={can('equipment.view_sensitive')}
        isDownloadingTemplate={isDownloading}
        templateError={templateError}
        onKindChange={(kind) => {
          setTemplateError(null);
          dispatch({ type: 'kindChanged', kind });
        }}
        onModeChange={(mode) => dispatch({ type: 'modeChanged', mode })}
        onCreateBranchesChange={(value) => dispatch({ type: 'createBranchesChanged', value })}
        onFileChange={(file) => dispatch({ type: 'fileChanged', file })}
        onDownloadTemplate={() => void downloadTemplate()}
        onCheck={() => void handleCheck()}
      />

      {failure !== null ? (
        <Box ref={failureRef} data-testid="import-failure" style={SCROLL_TARGET_STYLE}>
          <AdminAlert variant="danger">{describeFailure(t, failure, state.kind)}</AdminAlert>
        </Box>
      ) : null}

      {result !== null ? (
        <Box ref={resultRef} data-testid="import-result-anchor" style={SCROLL_TARGET_STYLE}>
          <ImportResultPanel
            key={runSeq}
            kind={state.kind}
            result={result}
            stage={phase === 'imported' ? 'commit' : 'check'}
          />
        </Box>
      ) : null}

      {/* Lúc đang ghi nút vẫn còn nhưng khóa, để gặp 429 thì tiêu điểm về lại đúng nút này. */}
      {phase === 'checked' || phase === 'importing' ? (
        <Stack gap="xs" align="flex-start">
          <Button
            type="button"
            className="vpm-touch-control"
            disabled={isLocked || commitBlock !== null}
            aria-haspopup="dialog"
            aria-describedby={
              commitBlock !== null
                ? blockReasonId
                : hasPreviousNotice
                  ? previousNoticeId
                  : undefined
            }
            onClick={openConfirm}
          >
            {t('excel:actions.commit')}
          </Button>
          {commitBlock !== null ? (
            <Text id={blockReasonId} size="sm" c={tokens.colors.muted}>
              {t(`excel:blocked.${commitBlock}`)}
            </Text>
          ) : null}
        </Stack>
      ) : null}

      {phase === 'imported' ? (
        <Stack gap="xs" align="flex-start">
          {can('equipment.view') ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={() => void navigate('/thiet-bi')}
            >
              {t('excel:actions.viewList')}
            </Button>
          ) : null}
          <Text size="sm" c={tokens.colors.muted}>
            {t('excel:actions.again')}
          </Text>
        </Stack>
      ) : null}

      {confirmSeq !== null && state.request !== null && result !== null ? (
        <ImportConfirmModal
          key={confirmSeq}
          opened
          request={state.request}
          result={result}
          isSubmitting={phase === 'importing'}
          onClose={() => setConfirmSeq(null)}
          onConfirm={() => void handleConfirm()}
        />
      ) : null}
    </Stack>
  );
}

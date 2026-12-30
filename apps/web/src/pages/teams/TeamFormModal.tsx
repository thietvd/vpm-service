import { Box, Button, Checkbox, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type {
  CreateTeamInput,
  StationDto,
  TeamCandidateDto,
  TeamDto,
  UpdateTeamInput,
} from '@vpm/shared';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { mapApiErrorToForm } from '../../i18n/form-errors';
import { orgKeys, useListCandidates } from '../../queries/org';
import type { ScopedSyncPhase } from '../../queries/scoped-write';
import { readSettledQuery } from '../../queries/settled-query';
import { tokens } from '../../theme/tokens.gen';
import { ConflictAlert } from '../customers/WriteFeedback';
import type { LatestRecord } from '../users/useLatestRecord';
import {
  filterEligibleLeads,
  isUsableTeam,
  MAX_TEAM_MEMBERS,
  normalizeMemberIds,
  TEAM_ERROR_CODE_TO_FIELD,
  TEAM_FORM_FIELDS,
} from './team-helpers';

const WRAPPABLE_NOTICE_STYLE = {
  display: 'inline-block',
  maxWidth: '100%',
  overflowWrap: 'anywhere' as const,
  wordBreak: 'break-word' as const,
};

export type TeamModalTarget =
  | { kind: 'create'; initialStationId: number | null; openSeq: number }
  | { kind: 'edit'; teamId: number; openSeq: number; listQueryKey: readonly unknown[] };

export type TeamFormSubmitPayload =
  | {
      kind: 'create';
      openSeq: number;
      stationSelectionSeq: number;
      input: CreateTeamInput;
      memberIds: number[];
    }
  | {
      kind: 'continue-members';
      openSeq: number;
      stationSelectionSeq: number;
      createdTeam: TeamDto;
      input: UpdateTeamInput;
    }
  | {
      kind: 'edit';
      openSeq: number;
      id: number;
      stationId: number;
      beforeTeam: TeamDto;
      input: UpdateTeamInput;
    };

export interface TeamFormModalProps {
  opened: boolean;
  target: TeamModalTarget | null;
  stations: readonly StationDto[];
  canManageTeams: boolean;
  sessionReady: boolean;
  userId: number | null;
  isSubmitting: boolean;
  isRetryingSession?: boolean;
  syncPhase: ScopedSyncPhase;
  submitError: unknown;
  conflict: (LatestRecord<TeamDto> & { reload: () => void }) | null;
  partialCreatedTeam: TeamDto | null;
  needsMembers?: boolean;
  settledTeam: TeamDto | undefined;
  isTeamsListFetching?: boolean;
  deniedCandidateStations?: ReadonlySet<number>;
  onLatestLoaded: (record: TeamDto) => void;
  onClose: () => void;
  onStationChanged?: (nextStationId: number | null, stationSelectionSeq: number) => void;
  onCandidatesDenied?: (stationId: number) => void;
  onCandidatesRetry?: (stationId: number) => void;
  onRetryTeamsList?: () => void;
  onRetrySessionRefresh?: () => void;
  onSubmit: (payload: TeamFormSubmitPayload) => Promise<void> | void;
}

interface TeamFormBodyProps extends Omit<TeamFormModalProps, 'target'> {
  target: TeamModalTarget;
  /** Latched opening snapshot of the team being edited (null in create mode). */
  baseTeam: TeamDto | null;
}

function TeamFormBody({
  opened,
  target,
  baseTeam,
  stations,
  canManageTeams,
  sessionReady,
  userId,
  isSubmitting,
  isRetryingSession = false,
  syncPhase,
  submitError,
  conflict,
  partialCreatedTeam,
  needsMembers = false,
  settledTeam,
  isTeamsListFetching = false,
  deniedCandidateStations,
  onLatestLoaded,
  onClose,
  onStationChanged,
  onCandidatesDenied,
  onCandidatesRetry,
  onRetryTeamsList,
  onRetrySessionRefresh,
  onSubmit,
}: TeamFormBodyProps) {
  const { t } = useTranslation(['teams', 'common', 'errors']);
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const [base, setBase] = useState<TeamDto | null>(() => baseTeam);
  const [stationId, setStationId] = useState<number | null>(() =>
    baseTeam ? baseTeam.station_id : target.kind === 'create' ? target.initialStationId : null,
  );
  const [stationSelectionSeq, setStationSelectionSeq] = useState(0);
  const [name, setName] = useState<string>(() => (baseTeam ? baseTeam.name : ''));
  const [leadUserId, setLeadUserId] = useState<number | null>(() =>
    baseTeam ? baseTeam.lead_user_id : null,
  );
  const [memberIds, setMemberIds] = useState<number[]>(() =>
    baseTeam ? normalizeMemberIds(baseTeam.members.map((m) => m.id)) : [],
  );
  const [active, setActive] = useState<boolean>(() => (baseTeam ? baseTeam.active : true));

  const [stationRequiredError, setStationRequiredError] = useState(false);
  const [nameRequiredError, setNameRequiredError] = useState(false);
  const [leadRequiredError, setLeadRequiredError] = useState(false);

  const savedTeam = partialCreatedTeam ?? base;

  const effectiveStationId = savedTeam ? savedTeam.station_id : stationId;

  const stationInScope =
    effectiveStationId !== null && stations.some((s) => s.id === effectiveStationId);

  const isStationCandidatesDenied =
    effectiveStationId !== null && (deniedCandidateStations?.has(effectiveStationId) ?? false);

  const candidatesEnabled =
    canManageTeams &&
    sessionReady &&
    effectiveStationId !== null &&
    effectiveStationId > 0 &&
    stationInScope &&
    !isStationCandidatesDenied;

  const candidatesQuery = useListCandidates(
    { station_id: effectiveStationId ?? 0 },
    candidatesEnabled,
  );

  // Subscribe to cache state transitions for this station key (including invalidateQueries with refetchType: 'none').
  const candidateQueryKey = useMemo(
    () =>
      effectiveStationId !== null && effectiveStationId > 0
        ? orgKeys.listCandidates(userId, { station_id: effectiveStationId })
        : null,
    [effectiveStationId, userId],
  );
  const candidateQueryHash = useMemo(
    () => (candidateQueryKey ? hashKey(candidateQueryKey) : ''),
    [candidateQueryKey],
  );
  const savedLeadId = savedTeam?.lead_user_id;
  useEffect(() => {
    if (candidateQueryKey === null || effectiveStationId === null) {
      return;
    }
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        event.query.queryHash !== candidateQueryHash
      ) {
        return;
      }
      const error: unknown = event.action.error;
      if (!(error instanceof ApiRequestError) || (error.status !== 403 && error.status !== 404)) {
        return;
      }
      // Drop the Select value as well as its options. Mantine retains labels for selected values.
      setLeadUserId((id) => (id === savedLeadId ? id : null));
      onCandidatesDenied?.(effectiveStationId);
      void queryClient.cancelQueries({ queryKey: candidateQueryKey, exact: true });
      queryClient.removeQueries({ queryKey: candidateQueryKey, exact: true });
    });
  }, [
    candidateQueryHash,
    candidateQueryKey,
    effectiveStationId,
    onCandidatesDenied,
    queryClient,
    savedLeadId,
  ]);

  const candidatesCacheSnapshot = useSyncExternalStore(
    (onStoreChange) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          candidateQueryHash &&
          event.query.queryHash === candidateQueryHash &&
          (event.type === 'updated' || event.type === 'removed')
        ) {
          onStoreChange();
        }
      }),
    () => {
      if (!candidateQueryKey) {
        return '';
      }
      const st = queryClient.getQueryState(candidateQueryKey);
      return `${st?.status ?? ''}:${st?.fetchStatus ?? ''}:${String(st?.isInvalidated ?? false)}:${st?.dataUpdatedAt ?? 0}`;
    },
  );

  // Strictly require settled candidates matching the exact current station query key.
  const activeCandidates: readonly TeamCandidateDto[] = useMemo(() => {
    void candidatesCacheSnapshot;
    if (
      !candidatesEnabled ||
      isStationCandidatesDenied ||
      effectiveStationId === null ||
      effectiveStationId <= 0
    ) {
      return [];
    }
    if (
      candidatesQuery.status !== 'success' ||
      candidatesQuery.isFetching ||
      candidatesQuery.isError ||
      !candidatesQuery.data
    ) {
      return [];
    }
    const settled = readSettledQuery<TeamCandidateDto[]>(
      queryClient,
      orgKeys.listCandidates(userId, { station_id: effectiveStationId }),
    );
    if (!settled || settled !== candidatesQuery.data) {
      return [];
    }
    return settled;
  }, [
    candidatesCacheSnapshot,
    candidatesEnabled,
    isStationCandidatesDenied,
    effectiveStationId,
    candidatesQuery.status,
    candidatesQuery.isFetching,
    candidatesQuery.isError,
    candidatesQuery.data,
    queryClient,
    userId,
  ]);

  const candidatesReady =
    candidatesEnabled &&
    !isStationCandidatesDenied &&
    candidatesQuery.status === 'success' &&
    !candidatesQuery.isFetching &&
    !candidatesQuery.isError &&
    !candidatesQuery.isPending &&
    activeCandidates === candidatesQuery.data;

  const eligibleLeads = useMemo(() => filterEligibleLeads(activeCandidates), [activeCandidates]);

  const stationOptions = useMemo(
    () =>
      stations.map((s) => ({
        value: String(s.id),
        label: s.name,
      })),
    [stations],
  );

  const leadOptions = useMemo(() => {
    const opts = eligibleLeads.map((candidate) => ({
      value: String(candidate.id),
      label: candidate.full_name,
    }));

    // In edit mode, preserve display of the existing lead if they are no longer in eligibleLeads.
    if (
      savedTeam !== null &&
      leadUserId !== null &&
      leadUserId === savedTeam.lead_user_id &&
      !opts.some((o) => o.value === String(leadUserId))
    ) {
      opts.unshift({ value: String(leadUserId), label: savedTeam.lead_full_name });
    }

    return opts;
  }, [eligibleLeads, savedTeam, leadUserId]);

  const mappedErrors = useMemo(
    () =>
      submitError
        ? mapApiErrorToForm(t, submitError, {
            fields: TEAM_FORM_FIELDS,
            codeToField: TEAM_ERROR_CODE_TO_FIELD,
          })
        : { fieldErrors: {}, general: null },
    [submitError, t],
  );

  const currentTeamId = savedTeam !== null ? savedTeam.id : null;

  const requiresSettledTeam = target.kind === 'edit' || partialCreatedTeam !== null;
  const isBlockedByUnsettled = requiresSettledTeam && settledTeam === undefined;
  const isLockedBySync = syncPhase !== 'idle';
  const isMembersMaxExceeded = memberIds.length > MAX_TEAM_MEMBERS;

  const submitDisabled =
    isSubmitting ||
    conflict !== null ||
    isLockedBySync ||
    isBlockedByUnsettled ||
    isMembersMaxExceeded ||
    !canManageTeams ||
    !candidatesReady ||
    effectiveStationId === null;

  const memberItems = useMemo(() => {
    const candidateIds = new Set(activeCandidates.map((c) => c.id));
    const retained = (savedTeam?.members ?? [])
      .filter((m) => !candidateIds.has(m.id))
      .map((m) => ({
        id: m.id,
        full_name: m.full_name,
        team_id: savedTeam?.id ?? null,
      }));
    return [...activeCandidates, ...retained];
  }, [activeCandidates, savedTeam]);

  const loadLatest = (record: TeamDto) => {
    if (!isUsableTeam(record)) {
      return;
    }
    if (target.kind === 'edit') {
      setBase(record);
    }
    setName(record.name);
    setLeadUserId(record.lead_user_id);
    setMemberIds(normalizeMemberIds(record.members.map((m) => m.id)));
    setActive(record.active);
    setStationRequiredError(false);
    setNameRequiredError(false);
    setLeadRequiredError(false);
    onLatestLoaded(record);
  };

  const handleStationSelectChange = (val: string | null) => {
    if (target.kind !== 'create' || partialCreatedTeam !== null) {
      return;
    }
    const parsed = val !== null ? Number(val) : null;
    const nextStationId =
      parsed !== null && Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;

    if (nextStationId === stationId) {
      return;
    }
    const nextSelectionSeq = stationSelectionSeq + 1;
    setStationId(nextStationId);
    setStationSelectionSeq(nextSelectionSeq);
    // 07B-3 & 07B-S1: Immediately clear selected lead and members on station switch.
    setLeadUserId(null);
    setMemberIds([]);
    setStationRequiredError(false);
    setLeadRequiredError(false);
    onStationChanged?.(nextStationId, nextSelectionSeq);
  };

  const toggleMember = (candidateId: number, checked: boolean) => {
    setMemberIds((prev) => {
      if (checked) {
        return normalizeMemberIds([...prev, candidateId]);
      }
      return prev.filter((id) => id !== candidateId);
    });
  };

  const handleSubmit = () => {
    if (submitDisabled) {
      return;
    }

    let invalid = false;
    if (effectiveStationId === null) {
      setStationRequiredError(true);
      invalid = true;
    } else {
      setStationRequiredError(false);
    }

    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameRequiredError(true);
      invalid = true;
    } else {
      setNameRequiredError(false);
    }

    const validLeadSelected =
      leadUserId !== null &&
      (eligibleLeads.some((c) => c.id === leadUserId) ||
        (savedTeam !== null && leadUserId === savedTeam.lead_user_id));
    if (!validLeadSelected || leadUserId === null) {
      setLeadRequiredError(true);
      invalid = true;
    } else {
      setLeadRequiredError(false);
    }

    if (invalid || effectiveStationId === null || leadUserId === null) {
      return;
    }

    const candidateIdSet = new Set(activeCandidates.map((c) => c.id));
    const filteredMembers = normalizeMemberIds(
      memberIds.filter(
        (id) =>
          candidateIdSet.has(id) ||
          (savedTeam !== null && savedTeam.members.some((m) => m.id === id)),
      ),
    );
    if (filteredMembers.length > MAX_TEAM_MEMBERS) {
      return;
    }

    if (partialCreatedTeam !== null) {
      if (!isUsableTeam(partialCreatedTeam)) {
        return;
      }
      void onSubmit({
        kind: 'continue-members',
        openSeq: target.openSeq,
        stationSelectionSeq,
        createdTeam: partialCreatedTeam,
        input: {
          name: trimmedName,
          lead_user_id: leadUserId,
          active,
          member_ids: filteredMembers,
          base_version: partialCreatedTeam.version,
        },
      });
      return;
    }

    if (target.kind === 'edit' && base !== null) {
      if (!isUsableTeam(base)) {
        return;
      }
      void onSubmit({
        kind: 'edit',
        openSeq: target.openSeq,
        id: base.id,
        stationId: base.station_id,
        beforeTeam: base,
        input: {
          name: trimmedName,
          lead_user_id: leadUserId,
          active,
          member_ids: filteredMembers,
          base_version: base.version,
        },
      });
      return;
    }

    void onSubmit({
      kind: 'create',
      openSeq: target.openSeq,
      stationSelectionSeq,
      input: {
        station_id: effectiveStationId,
        name: trimmedName,
        lead_user_id: leadUserId,
        active,
      },
      memberIds: filteredMembers,
    });
  };

  const title =
    partialCreatedTeam !== null
      ? t('teams:teams.form.continueMembersTitle')
      : target.kind === 'edit'
        ? t('teams:teams.form.editTitle')
        : t('teams:teams.form.createTitle');

  const leadPlaceholder =
    effectiveStationId === null
      ? t('teams:teams.form.leadSelectStationFirst')
      : candidatesQuery.isPending && candidatesEnabled
        ? t('teams:teams.form.leadLoading')
        : candidatesReady && leadOptions.length === 0
          ? t('teams:teams.form.leadEmpty')
          : t('teams:teams.form.leadPlaceholder');

  const leadDisabled =
    isSubmitting || !canManageTeams || effectiveStationId === null || !candidatesReady;

  const isSessionRecovery =
    syncPhase === 'session_refresh_failed' || syncPhase === 'refreshing_session';
  const isLegacyConflictError =
    submitError instanceof ApiRequestError && submitError.code === 'CONFLICT';
  const showInDialogSessionRefreshFailed = syncPhase === 'session_refresh_failed';
  const showCreatedWithoutMembers =
    conflict === null &&
    needsMembers &&
    submitError !== null &&
    (!isSessionRecovery || isLegacyConflictError);
  const showReloadInCreatedWithoutMembers =
    showCreatedWithoutMembers && isBlockedByUnsettled && !isSessionRecovery;
  const showInDialogUnsettledAlert =
    conflict === null && !showCreatedWithoutMembers && isBlockedByUnsettled && !isSessionRecovery;
  const effectiveGeneralError =
    conflict !== null || showCreatedWithoutMembers || (isSessionRecovery && !isLegacyConflictError)
      ? null
      : mappedErrors.general;
  const hasAnyNotice =
    conflict !== null ||
    showCreatedWithoutMembers ||
    showInDialogSessionRefreshFailed ||
    showInDialogUnsettledAlert;

  return (
    <FormModalShell
      opened={opened}
      title={title}
      isSubmitting={isSubmitting}
      submitLabel={isSubmitting ? t('teams:teams.actions.saving') : t('teams:teams.actions.save')}
      cancelLabel={
        conflict?.status === 'missing' ? t('common:close') : t('teams:teams.actions.cancel')
      }
      submitDisabled={submitDisabled}
      generalError={effectiveGeneralError}
      notice={
        hasAnyNotice ? (
          <>
            {conflict !== null ? <ConflictAlert latest={conflict} onLoad={loadLatest} /> : null}

            {showCreatedWithoutMembers && partialCreatedTeam !== null ? (
              <AdminAlert
                variant="warning"
                action={
                  showReloadInCreatedWithoutMembers &&
                  onRetryTeamsList &&
                  !isTeamsListFetching ? (
                    <Button
                      type="button"
                      variant="default"
                      className="vpm-touch-control"
                      onClick={onRetryTeamsList}
                    >
                      {t('teams:teams.actions.retryReload')}
                    </Button>
                  ) : undefined
                }
              >
                <span style={WRAPPABLE_NOTICE_STYLE}>
                  {t('teams:teams.notices.createdWithoutMembers', {
                    name: partialCreatedTeam.name,
                  })}
                </span>
                {mappedErrors.general ? (
                  <>
                    <br />
                    <span style={WRAPPABLE_NOTICE_STYLE}>{mappedErrors.general}</span>
                  </>
                ) : null}
                {showReloadInCreatedWithoutMembers ? (
                  <>
                    <br />
                    <span style={WRAPPABLE_NOTICE_STYLE}>
                      {t('teams:teams.form.membersNotReady')}
                    </span>
                  </>
                ) : null}
              </AdminAlert>
            ) : null}

            {showInDialogSessionRefreshFailed ? (
              <AdminAlert
                variant="warning"
                action={
                  onRetrySessionRefresh ? (
                    <Button
                      type="button"
                      variant="default"
                      className="vpm-touch-control"
                      loading={isRetryingSession}
                      disabled={isRetryingSession}
                      onClick={onRetrySessionRefresh}
                    >
                      {t('teams:teams.actions.retrySession')}
                    </Button>
                  ) : undefined
                }
              >
                <span style={WRAPPABLE_NOTICE_STYLE}>
                  {partialCreatedTeam
                    ? t('teams:teams.notices.savedSessionFailed', { name: partialCreatedTeam.name })
                    : t('teams:teams.notices.savedSessionFailedGeneric')}
                </span>
              </AdminAlert>
            ) : null}

            {showInDialogUnsettledAlert ? (
              <AdminAlert
                variant="warning"
                action={
                  onRetryTeamsList && !isTeamsListFetching ? (
                    <Button
                      type="button"
                      variant="default"
                      className="vpm-touch-control"
                      onClick={onRetryTeamsList}
                    >
                      {t('teams:teams.actions.retryReload')}
                    </Button>
                  ) : undefined
                }
              >
                {t('teams:teams.form.membersNotReady')}
              </AdminAlert>
            ) : null}
          </>
        ) : null
      }
      onClose={onClose}
      onSubmit={handleSubmit}
      size="lg"
    >
      <Select
        required
        label={t('teams:teams.form.station')}
        placeholder={t('teams:teams.form.stationPlaceholder')}
        data={stationOptions}
        value={effectiveStationId !== null ? String(effectiveStationId) : null}
        allowDeselect={false}
        searchable={stationOptions.length > 8}
        disabled={
          isSubmitting || !canManageTeams || target.kind === 'edit' || partialCreatedTeam !== null
        }
        error={stationRequiredError ? t('teams:teams.form.stationRequired') : undefined}
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={{
          input: {
            fontSize: tokens.typography['body-lg'].fontSize,
          },
        }}
        onChange={handleStationSelectChange}
      />

      <TextInput
        required
        label={t('teams:teams.form.name')}
        placeholder={t('teams:teams.form.namePlaceholder')}
        value={name}
        maxLength={200}
        disabled={isSubmitting || !canManageTeams}
        error={
          nameRequiredError ? t('teams:teams.form.nameRequired') : mappedErrors.fieldErrors['name']
        }
        classNames={{ input: 'vpm-touch-input' }}
        styles={{
          input: {
            fontSize: tokens.typography['body-lg'].fontSize,
          },
        }}
        onChange={(e) => {
          setName(e.currentTarget.value);
          if (nameRequiredError) {
            setNameRequiredError(false);
          }
        }}
      />

      <Select
        required
        label={t('teams:teams.form.lead')}
        placeholder={leadPlaceholder}
        data={leadOptions}
        value={leadUserId !== null ? String(leadUserId) : null}
        allowDeselect={false}
        searchable={leadOptions.length > 8}
        disabled={leadDisabled}
        error={
          leadRequiredError
            ? t('teams:teams.form.leadRequired')
            : mappedErrors.fieldErrors['lead_user_id']
        }
        classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
        styles={{
          input: {
            fontSize: tokens.typography['body-lg'].fontSize,
          },
        }}
        onChange={(val) => {
          if (val === null) {
            setLeadUserId(null);
            return;
          }
          const parsed = Number(val);
          if (Number.isSafeInteger(parsed) && parsed >= 1) {
            setLeadUserId(parsed);
            if (leadRequiredError) {
              setLeadRequiredError(false);
            }
          }
        }}
      />

      <Stack data-testid="team-members-section" gap="xs" style={{ minWidth: 0 }}>
        <Group justify="space-between" align="center" wrap="wrap" gap="xs">
          <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
            {t('teams:teams.form.members')}
          </Text>
          {memberIds.length > 0 ? (
            <Button
              type="button"
              variant="subtle"
              size="xs"
              className="vpm-touch-control"
              disabled={isSubmitting || !canManageTeams}
              style={{
                minHeight: tokens.spacing['touch-target'],
                minWidth: tokens.spacing['touch-target'],
              }}
              onClick={() => setMemberIds([])}
            >
              {t('teams:teams.actions.clearMembers')}
            </Button>
          ) : null}
        </Group>

        <Text size="xs" c={tokens.colors.muted}>
          {t('teams:teams.form.membersHint')}
        </Text>

        {isMembersMaxExceeded ? (
          <AdminAlert variant="danger">
            {t('teams:teams.form.membersMaxExceeded', { max: MAX_TEAM_MEMBERS })}
          </AdminAlert>
        ) : null}

        {mappedErrors.fieldErrors['member_ids'] ? (
          <AdminAlert variant="danger">{mappedErrors.fieldErrors['member_ids']}</AdminAlert>
        ) : null}

        {effectiveStationId === null ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersSelectStationFirst')}
          </Text>
        ) : !stationInScope ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersLoadError')}
          </Text>
        ) : isStationCandidatesDenied || candidatesQuery.isError ? (
          <AdminAlert
            variant="danger"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => {
                  if (isStationCandidatesDenied && effectiveStationId !== null) {
                    onCandidatesRetry?.(effectiveStationId);
                  } else {
                    void candidatesQuery.refetch();
                  }
                }}
              >
                {t('common:retry')}
              </Button>
            }
          >
            {t('teams:teams.form.membersLoadError')}
          </AdminAlert>
        ) : candidatesQuery.isPending || candidatesQuery.isFetching ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersLoading')}
          </Text>
        ) : !candidatesReady ? (
          <AdminAlert
            variant="warning"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                disabled={!candidatesEnabled || candidatesQuery.fetchStatus !== 'idle'}
                onClick={() => void candidatesQuery.refetch()}
              >
                {t('teams:teams.actions.reloadCandidates')}
              </Button>
            }
          >
            {t('teams:teams.form.candidatesNotReady')}
          </AdminAlert>
        ) : (
          <>
            {activeCandidates.length === 0 ? (
              <Text size="sm" c={tokens.colors.muted}>
                {t('teams:teams.form.membersEmpty')}
              </Text>
            ) : null}
            {memberItems.length > 0 ? (
              <Box
                data-testid="team-members-list"
                style={{
                  border: `1px solid ${tokens.colors.border}`,
                  borderRadius: tokens.rounded.md,
                  padding: tokens.spacing.xs,
                  minWidth: 0,
                  ...(isDesktop ? { maxHeight: '14rem', overflowY: 'auto' as const } : {}),
                }}
              >
                <Stack gap={2} style={{ minWidth: 0 }}>
                  {memberItems.map((candidate) => {
                    const checked = memberIds.includes(candidate.id);
                    const inOtherTeam =
                      candidate.team_id !== null &&
                      (currentTeamId === null || candidate.team_id !== currentTeamId);

                    return (
                      <Checkbox
                        key={candidate.id}
                        label={
                          inOtherTeam
                            ? `${candidate.full_name} (${t('teams:teams.form.memberInAnotherTeam')})`
                            : candidate.full_name
                        }
                        checked={checked}
                        disabled={isSubmitting || !canManageTeams}
                        onChange={(e) => toggleMember(candidate.id, e.currentTarget.checked)}
                        styles={{
                          root: {
                            minHeight: tokens.spacing['touch-target'],
                            display: 'flex',
                            alignItems: 'center',
                          },
                          body: {
                            width: '100%',
                            alignItems: 'center',
                          },
                          labelWrapper: {
                            flex: 1,
                            minWidth: 0,
                          },
                          label: {
                            display: 'flex',
                            alignItems: 'center',
                            minHeight: tokens.spacing['touch-target'],
                            minWidth: tokens.spacing['touch-target'],
                            width: '100%',
                            overflowWrap: 'anywhere',
                            cursor: isSubmitting ? 'not-allowed' : 'pointer',
                          },
                        }}
                      />
                    );
                  })}
                </Stack>
              </Box>
            ) : null}
          </>
        )}
      </Stack>

      <Checkbox
        label={t('teams:teams.form.active')}
        checked={active}
        disabled={isSubmitting || !canManageTeams}
        error={mappedErrors.fieldErrors['active']}
        onChange={(e) => setActive(e.currentTarget.checked)}
        styles={{
          root: {
            minHeight: tokens.spacing['touch-target'],
            display: 'flex',
            alignItems: 'center',
          },
          body: {
            width: '100%',
            alignItems: 'center',
          },
          labelWrapper: {
            flex: 1,
            minWidth: 0,
          },
          label: {
            display: 'flex',
            alignItems: 'center',
            minHeight: tokens.spacing['touch-target'],
            minWidth: tokens.spacing['touch-target'],
            width: '100%',
            cursor: isSubmitting ? 'not-allowed' : 'pointer',
          },
        }}
      />
    </FormModalShell>
  );
}

interface EditTeamModalHostProps extends Omit<TeamFormModalProps, 'target'> {
  target: Extract<TeamModalTarget, { kind: 'edit' }>;
}

/**
 * Waits until a settled TeamDto (with valid members array) is available for this open session,
 * latches it ONCE as the opening snapshot (`baseTeam`), and then mounts `TeamFormBody`.
 * Subsequent background GETs never overwrite the user's draft or mutate `beforeTeam`.
 */
function EditTeamModalHost(props: EditTeamModalHostProps) {
  const { t } = useTranslation(['teams', 'common']);
  const {
    opened,
    target,
    settledTeam,
    isTeamsListFetching = false,
    onClose,
    onRetryTeamsList,
  } = props;

  const matchingSettled =
    settledTeam !== undefined && settledTeam.id === target.teamId && isUsableTeam(settledTeam)
      ? settledTeam
      : null;

  const [latchedBaseTeam, setLatchedBaseTeam] = useState<TeamDto | null>(() => matchingSettled);

  if (latchedBaseTeam === null && matchingSettled !== null) {
    setLatchedBaseTeam(matchingSettled);
  }

  if (latchedBaseTeam === null) {
    return (
      <FormModalShell
        opened={opened}
        title={t('teams:teams.form.editTitle')}
        isSubmitting={false}
        submitLabel={t('teams:teams.actions.save')}
        cancelLabel={t('teams:teams.actions.cancel')}
        submitDisabled
        onClose={onClose}
        onSubmit={() => {}}
        size="lg"
      >
        <AdminAlert
          variant="warning"
          action={
            onRetryTeamsList && !isTeamsListFetching ? (
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={onRetryTeamsList}
              >
                {t('teams:teams.actions.retryReload')}
              </Button>
            ) : undefined
          }
        >
          {t('teams:teams.form.membersNotReady')}
        </AdminAlert>
      </FormModalShell>
    );
  }

  return (
    <TeamFormBody
      key={`edit-ready:${target.teamId}:${target.openSeq}`}
      {...props}
      target={target}
      baseTeam={latchedBaseTeam}
    />
  );
}

export function TeamFormModal(props: TeamFormModalProps) {
  const { opened, target } = props;
  if (!opened || !target) {
    return null;
  }
  if (target.kind === 'edit') {
    return (
      <EditTeamModalHost
        key={`edit:${target.teamId}:${target.openSeq}`}
        {...props}
        target={target}
      />
    );
  }
  return (
    <TeamFormBody key={`create:${target.openSeq}`} {...props} target={target} baseTeam={null} />
  );
}

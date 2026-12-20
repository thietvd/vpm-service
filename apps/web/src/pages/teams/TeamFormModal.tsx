import { Box, Button, Checkbox, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useQueryClient } from '@tanstack/react-query';
import type {
  CreateTeamInput,
  StationDto,
  TeamCandidateDto,
  TeamDto,
  UpdateTeamInput,
} from '@vpm/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { mapApiErrorToForm } from '../../i18n/form-errors';
import { orgKeys, useListCandidates } from '../../queries/org';
import type { ScopedSyncPhase } from '../../queries/scoped-write';
import { tokens } from '../../theme/tokens.gen';
import {
  filterEligibleLeads,
  normalizeMemberIds,
  TEAM_ERROR_CODE_TO_FIELD,
  TEAM_FORM_FIELDS,
} from './team-helpers';

export type TeamModalTarget =
  | { kind: 'create'; initialStationId: number | null; openSeq: number }
  | { kind: 'edit'; team: TeamDto; openSeq: number; listQueryKey: readonly unknown[] };

export type TeamFormSubmitPayload =
  | {
      kind: 'create';
      openSeq: number;
      input: CreateTeamInput;
      memberIds: number[];
    }
  | {
      kind: 'continue-members';
      openSeq: number;
      createdTeam: TeamDto;
      input: UpdateTeamInput;
    }
  | {
      kind: 'edit';
      openSeq: number;
      id: number;
      stationId: number;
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
  syncPhase: ScopedSyncPhase;
  submitError: unknown;
  partialCreatedTeam: TeamDto | null;
  editTeamSettled: boolean;
  onClose: () => void;
  onStationChanged?: () => void;
  onSubmit: (payload: TeamFormSubmitPayload) => Promise<void> | void;
}

function getTargetKey(target: TeamModalTarget | null): string {
  if (!target) {
    return 'closed';
  }
  if (target.kind === 'create') {
    return `create:${target.openSeq}`;
  }
  return `edit:${target.team.id}:${target.openSeq}`;
}

interface TeamFormBodyProps {
  opened: boolean;
  target: TeamModalTarget;
  stations: readonly StationDto[];
  canManageTeams: boolean;
  sessionReady: boolean;
  userId: number | null;
  isSubmitting: boolean;
  syncPhase: ScopedSyncPhase;
  submitError: unknown;
  partialCreatedTeam: TeamDto | null;
  editTeamSettled: boolean;
  onClose: () => void;
  onStationChanged?: () => void;
  onSubmit: (payload: TeamFormSubmitPayload) => Promise<void> | void;
}

function TeamFormBody({
  opened,
  target,
  stations,
  canManageTeams,
  sessionReady,
  userId,
  isSubmitting,
  syncPhase,
  submitError,
  partialCreatedTeam,
  editTeamSettled,
  onClose,
  onStationChanged,
  onSubmit,
}: TeamFormBodyProps) {
  const { t } = useTranslation(['teams', 'common', 'errors']);
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const [stationId, setStationId] = useState<number | null>(() =>
    target.kind === 'edit' ? target.team.station_id : target.initialStationId,
  );
  const [name, setName] = useState<string>(() => (target.kind === 'edit' ? target.team.name : ''));
  const [leadUserId, setLeadUserId] = useState<number | null>(() =>
    target.kind === 'edit' ? target.team.lead_user_id : null,
  );
  const [memberIds, setMemberIds] = useState<number[]>(() =>
    target.kind === 'edit' && Array.isArray(target.team.members)
      ? normalizeMemberIds(target.team.members.map((m) => m.id))
      : [],
  );
  const [active, setActive] = useState<boolean>(() =>
    target.kind === 'edit' ? target.team.active : true,
  );

  const [stationRequiredError, setStationRequiredError] = useState(false);
  const [nameRequiredError, setNameRequiredError] = useState(false);
  const [leadRequiredError, setLeadRequiredError] = useState(false);

  const effectiveStationId = partialCreatedTeam
    ? partialCreatedTeam.station_id
    : target.kind === 'edit'
      ? target.team.station_id
      : stationId;

  const stationInScope =
    effectiveStationId !== null && stations.some((s) => s.id === effectiveStationId);

  const candidatesEnabled =
    canManageTeams &&
    sessionReady &&
    effectiveStationId !== null &&
    effectiveStationId > 0 &&
    (target.kind === 'edit' || stationInScope);

  const candidatesQuery = useListCandidates(
    { station_id: effectiveStationId ?? 0 },
    candidatesEnabled,
  );

  // Strictly match candidates to the currently selected station's exact query key.
  const activeCandidates: readonly TeamCandidateDto[] = useMemo(() => {
    if (!candidatesEnabled || effectiveStationId === null || effectiveStationId <= 0) {
      return [];
    }
    if (!candidatesQuery.isSuccess || candidatesQuery.isError || !candidatesQuery.data) {
      return [];
    }
    const cachedForStation = queryClient.getQueryData<TeamCandidateDto[]>(
      orgKeys.listCandidates(userId, { station_id: effectiveStationId }),
    );
    if (cachedForStation !== candidatesQuery.data) {
      return [];
    }
    return candidatesQuery.data;
  }, [
    candidatesEnabled,
    effectiveStationId,
    candidatesQuery.isSuccess,
    candidatesQuery.isError,
    candidatesQuery.data,
    queryClient,
    userId,
  ]);

  const candidatesReady =
    candidatesEnabled &&
    candidatesQuery.isSuccess &&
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
      target.kind === 'edit' &&
      leadUserId !== null &&
      leadUserId === target.team.lead_user_id &&
      !opts.some((o) => o.value === String(leadUserId))
    ) {
      const fromMembers = Array.isArray(target.team.members)
        ? target.team.members.find((m) => m.id === leadUserId)
        : undefined;
      opts.unshift({
        value: String(leadUserId),
        label: fromMembers ? fromMembers.full_name : t('teams:teams.form.currentLeadFallback'),
      });
    }

    return opts;
  }, [eligibleLeads, target, leadUserId, t]);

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

  const currentTeamId =
    partialCreatedTeam !== null
      ? partialCreatedTeam.id
      : target.kind === 'edit'
        ? target.team.id
        : null;

  const isEditBlockedByUnsettled = target.kind === 'edit' && !editTeamSettled;
  const isLockedBySync = syncPhase !== 'idle';

  const submitDisabled =
    isSubmitting ||
    isLockedBySync ||
    isEditBlockedByUnsettled ||
    !canManageTeams ||
    !candidatesReady ||
    effectiveStationId === null;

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
    setStationId(nextStationId);
    // 07B-3 & 07B-S1: Immediately clear selected lead and members on station switch.
    setLeadUserId(null);
    setMemberIds([]);
    setStationRequiredError(false);
    setLeadRequiredError(false);
    onStationChanged?.();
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
        (target.kind === 'edit' && leadUserId === target.team.lead_user_id));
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
          (target.kind === 'edit' &&
            Array.isArray(target.team.members) &&
            target.team.members.some((m) => m.id === id)),
      ),
    );

    if (partialCreatedTeam !== null) {
      void onSubmit({
        kind: 'continue-members',
        openSeq: target.openSeq,
        createdTeam: partialCreatedTeam,
        input: {
          name: trimmedName,
          lead_user_id: leadUserId,
          active,
          member_ids: filteredMembers,
        },
      });
      return;
    }

    if (target.kind === 'edit') {
      void onSubmit({
        kind: 'edit',
        openSeq: target.openSeq,
        id: target.team.id,
        stationId: target.team.station_id,
        input: {
          name: trimmedName,
          lead_user_id: leadUserId,
          active,
          member_ids: filteredMembers,
        },
      });
      return;
    }

    void onSubmit({
      kind: 'create',
      openSeq: target.openSeq,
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
      : candidatesQuery.isPending
        ? t('teams:teams.form.leadLoading')
        : leadOptions.length === 0
          ? t('teams:teams.form.leadEmpty')
          : t('teams:teams.form.leadPlaceholder');

  const leadDisabled =
    isSubmitting || !canManageTeams || effectiveStationId === null || !candidatesReady;

  return (
    <FormModalShell
      opened={opened}
      title={title}
      isSubmitting={isSubmitting}
      submitLabel={isSubmitting ? t('teams:teams.actions.saving') : t('teams:teams.actions.save')}
      cancelLabel={t('teams:teams.actions.cancel')}
      submitDisabled={submitDisabled}
      generalError={mappedErrors.general}
      onClose={onClose}
      onSubmit={handleSubmit}
      size="lg"
    >
      {partialCreatedTeam !== null ? (
        <AdminAlert variant="warning">
          {t('teams:teams.notices.createdWithoutMembers', { name: partialCreatedTeam.name })}
        </AdminAlert>
      ) : null}

      {isEditBlockedByUnsettled ? (
        <AdminAlert variant="warning">{t('teams:teams.form.membersNotReady')}</AdminAlert>
      ) : null}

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

      <Stack gap="xs" style={{ minWidth: 0 }}>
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

        {mappedErrors.fieldErrors['member_ids'] ? (
          <AdminAlert variant="danger">{mappedErrors.fieldErrors['member_ids']}</AdminAlert>
        ) : null}

        {effectiveStationId === null ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersSelectStationFirst')}
          </Text>
        ) : candidatesQuery.isError ? (
          <AdminAlert
            variant="danger"
            action={
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                onClick={() => void candidatesQuery.refetch()}
              >
                {t('common:retry')}
              </Button>
            }
          >
            {t('teams:teams.form.membersLoadError')}
          </AdminAlert>
        ) : candidatesQuery.isPending ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersLoading')}
          </Text>
        ) : activeCandidates.length === 0 ? (
          <Text size="sm" c={tokens.colors.muted}>
            {t('teams:teams.form.membersEmpty')}
          </Text>
        ) : (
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
              {activeCandidates.map((candidate) => {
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

export function TeamFormModal(props: TeamFormModalProps) {
  const { opened, target } = props;
  if (!opened || !target) {
    return null;
  }
  return <TeamFormBody key={getTargetKey(target)} {...props} target={target} />;
}

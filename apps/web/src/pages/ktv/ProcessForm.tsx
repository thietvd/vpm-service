import { Card, Select, Stack, Text, Textarea } from '@mantine/core';
import {
  FAULT_CAUSES,
  FIELD_SOLUTION_STATUSES,
  type FaultCause,
  type FieldSolutionStatus,
} from '@vpm/shared';
import type { ProcessField } from '@vpm/ticket-rules';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';

export interface ProcessFormValues {
  problem_description: string;
  service_details: string;
  fault_cause: FaultCause | null;
  solution_status: FieldSolutionStatus | null;
}

export interface ProcessFormProps {
  values: ProcessFormValues;
  readOnly: boolean;
  disabled?: boolean;
  fieldErrors?: Partial<Record<ProcessField, string>>;
  firstInputRef?: RefObject<HTMLTextAreaElement | null>;
  onChange: (next: ProcessFormValues) => void;
}

export function ProcessForm({
  values,
  readOnly,
  disabled = false,
  fieldErrors = {},
  firstInputRef,
  onChange,
}: ProcessFormProps) {
  const { t } = useTranslation(['ktv', 'ticket']);

  const faultCauseOptions = FAULT_CAUSES.map((code) => ({
    value: code,
    label: t(`ticket:faultCauses.${code}`),
  }));

  const solutionStatusOptions = FIELD_SOLUTION_STATUSES.map((code) => ({
    value: code,
    label: t(`ticket:solutionStatuses.${code}`),
  }));

  const inputStyles = {
    input: {
      fontSize: tokens.typography['body-lg'].fontSize,
    },
    label: {
      fontSize: tokens.typography['label-md'].fontSize,
      fontWeight: tokens.typography['label-md'].fontWeight,
      color: tokens.colors.text,
      marginBottom: tokens.spacing.xs,
    },
    error: {
      color: tokens.colors.danger,
      fontSize: tokens.typography['body-sm'].fontSize,
    },
  };

  const dash = t('ticket:emptyValue');

  return (
    <Card
      id="process-form"
      data-testid="ktv-process-form"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
      }}
    >
      <Stack gap="md">
        <Text
          fw={tokens.typography['title-md'].fontWeight}
          style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
        >
          {t('ktv:process.title')}
        </Text>

        {readOnly ? (
          <Stack gap="sm">
            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.problem_description')}
              </Text>
              <Text style={{ fontSize: tokens.typography['body-lg'].fontSize }}>
                {values.problem_description.trim() || dash}
              </Text>
            </Stack>

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.service_details')}
              </Text>
              <Text style={{ fontSize: tokens.typography['body-lg'].fontSize }}>
                {values.service_details.trim() || dash}
              </Text>
            </Stack>

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.fault_cause')}
              </Text>
              <Text style={{ fontSize: tokens.typography['body-lg'].fontSize }}>
                {values.fault_cause ? t(`ticket:faultCauses.${values.fault_cause}`) : dash}
              </Text>
            </Stack>

            <Stack gap={2}>
              <Text
                style={{
                  fontSize: tokens.typography['label-sm'].fontSize,
                  fontWeight: tokens.typography['label-sm'].fontWeight,
                  color: tokens.colors.muted,
                }}
              >
                {t('ticket:fields.solution_status')}
              </Text>
              <Text style={{ fontSize: tokens.typography['body-lg'].fontSize }}>
                {values.solution_status
                  ? t(`ticket:solutionStatuses.${values.solution_status}`)
                  : dash}
              </Text>
            </Stack>
          </Stack>
        ) : (
          <Stack gap="md">
            <Textarea
              ref={firstInputRef}
              label={t('ticket:fields.problem_description')}
              placeholder={t('ktv:process.problemPlaceholder')}
              minRows={3}
              autosize
              withAsterisk
              disabled={disabled}
              value={values.problem_description}
              error={fieldErrors.problem_description}
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => {
                onChange({ ...values, problem_description: event.currentTarget.value });
              }}
            />

            <Textarea
              label={t('ticket:fields.service_details')}
              placeholder={t('ktv:process.servicePlaceholder')}
              minRows={3}
              autosize
              withAsterisk
              disabled={disabled}
              value={values.service_details}
              error={fieldErrors.service_details}
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => {
                onChange({ ...values, service_details: event.currentTarget.value });
              }}
            />

            <Select
              label={t('ticket:fields.fault_cause')}
              placeholder={t('ktv:process.faultCausePlaceholder')}
              data={faultCauseOptions}
              value={values.fault_cause}
              error={fieldErrors.fault_cause}
              disabled={disabled}
              withAsterisk
              searchable
              clearable
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(val) => {
                onChange({ ...values, fault_cause: val ?? null });
              }}
            />

            <Select
              label={t('ticket:fields.solution_status')}
              placeholder={t('ktv:process.solutionStatusPlaceholder')}
              data={solutionStatusOptions}
              value={values.solution_status}
              error={fieldErrors.solution_status}
              disabled={disabled}
              withAsterisk
              clearable
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(val) => {
                onChange({
                  ...values,
                  solution_status: val ?? null,
                });
              }}
            />
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

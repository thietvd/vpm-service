import { Stack } from '@mantine/core';
import type { EquipmentModuleNodeDto } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { ListStates } from '../../components/admin/ListStates';
import { equipmentDetailKeys, useGetEquipmentModules } from '../../queries/equipment-detail';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { formatDateOnly } from './equipment-filters';
import { useReloadDetailOnDenied } from './EquipmentHistoryPanels';
import { EquipmentFacts, EquipmentPanelCard, type EquipmentFact } from './EquipmentInfoPanels';

const TEXT_FIELDS = [
  'sparepart_code',
  'description',
  'brand',
  'model_type',
  'serial_no',
  'factory_serial_no',
  'hardware_version',
  'software_version',
] as const;

function ModuleList({
  nodes,
  isRoot = false,
}: {
  nodes: readonly EquipmentModuleNodeDto[];
  isRoot?: boolean;
}) {
  return (
    <ul
      style={{
        listStyle: 'none',
        margin: 0,
        // Thụt ít để tầng ba vẫn đủ rộng ở khổ điện thoại.
        padding: isRoot ? 0 : `0 0 0 ${tokens.spacing.md}`,
        borderLeft: isRoot ? undefined : `2px solid ${tokens.colors.border}`,
      }}
    >
      {nodes.map((node) => (
        <ModuleItem key={node.id} node={node} />
      ))}
    </ul>
  );
}

function ModuleItem({ node }: { node: EquipmentModuleNodeDto }) {
  const { t } = useTranslation(['equipment-detail', 'equipment']);
  const dash = t('equipment:emptyValue');
  const { warranty_start: start, warranty_end: end } = node;
  const facts: EquipmentFact[] = [
    ...TEXT_FIELDS.map((field): EquipmentFact => [
      t(`equipment-detail:modules.fields.${field}`),
      node[field] ?? dash,
    ]),
    [t('equipment-detail:modules.fields.made_date'), formatDateOnly(node.made_date, dash)],
    [
      t('equipment-detail:modules.fields.warranty'),
      start === null && end === null
        ? dash
        : t('equipment:lookup.warrantyRange', {
            start: formatDateOnly(start, dash),
            end: formatDateOnly(end, dash),
          }),
    ],
  ];

  return (
    <li data-module-id={node.id} style={{ padding: `${tokens.spacing.md} 0` }}>
      <Stack gap="md">
        <EquipmentFacts facts={facts} />
        {node.children.length > 0 ? <ModuleList nodes={node.children} /> : null}
      </Stack>
    </li>
  );
}

export function EquipmentModulesPanel({ equipmentId }: { equipmentId: number }) {
  const { t } = useTranslation('equipment-detail');
  const { me } = useSession();
  const denied = useDeniedQuery(
    equipmentDetailKeys.getEquipmentModules(me?.id ?? null, equipmentId),
  );
  const query = useGetEquipmentModules(equipmentId, denied.deniedError === null);
  const source = toSourceState(query, denied);
  useReloadDetailOnDenied(equipmentId, denied.deniedError);
  const flatten = (nodes: readonly EquipmentModuleNodeDto[]): EquipmentModuleNodeDto[] =>
    nodes.flatMap((node) => [{ ...node, children: [] }, ...flatten(node.children)]);
  const modules = flatten(source.data ?? []);

  return (
    <EquipmentPanelCard testId="equipment-modules" title={t('equipment-detail:modules.title')}>
      <ListStates
        isLoading={source.isPending}
        error={denied.deniedError ?? query.error}
        onRetry={source.retry}
        isEmpty={modules.length === 0}
        emptyMessage={t('equipment-detail:modules.empty')}
      >
        <ModuleList nodes={modules} isRoot />
      </ListStates>
    </EquipmentPanelCard>
  );
}

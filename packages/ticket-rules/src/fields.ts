import { TICKET_TYPE } from '@vpm/shared';

export const PROCESS_FIELDS = [
  'problem_description',
  'service_details',
  'fault_cause',
  'solution_status',
] as const;

export type ProcessField = (typeof PROCESS_FIELDS)[number];

export interface CreateTicketFieldInput {
  equipment_id?: number | null;
  station_id?: number | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  ticket_type?: number | null;
  fault_description?: string | null;
  equipment_type?: string | null;
  tower?: 'LEFT' | 'RIGHT' | null;
}

const TOWER_REQUIRED_EQUIPMENT_TYPES = new Set(['VTM', 'CDM', 'CRS']);

function isBlank(value: string | null | undefined): boolean {
  return value == null || value.trim() === '';
}

export function missingProcessFields(
  t: Partial<Record<ProcessField, string | null>>,
): ProcessField[] {
  const missing: ProcessField[] = [];
  for (const field of PROCESS_FIELDS) {
    if (isBlank(t[field])) {
      missing.push(field);
    }
  }
  return missing;
}

export function missingCreateFields(
  input: CreateTicketFieldInput,
  opts: { manual: boolean },
): string[] {
  const missing: string[] = [];

  if (input.equipment_id == null) {
    missing.push('equipment_id');
  }
  if (input.station_id == null) {
    missing.push('station_id');
  }
  if (input.ticket_type == null) {
    missing.push('ticket_type');
  }
  if (isBlank(input.fault_description)) {
    missing.push('fault_description');
  }
  if (opts.manual && isBlank(input.contact_name)) {
    missing.push('contact_name');
  }

  const equipmentType = input.equipment_type?.trim().toUpperCase();
  const needsTower =
    input.ticket_type === TICKET_TYPE.CORRECTIVE &&
    equipmentType != null &&
    TOWER_REQUIRED_EQUIPMENT_TYPES.has(equipmentType);

  if (needsTower && isBlank(input.tower)) {
    missing.push('tower');
  }

  return missing;
}

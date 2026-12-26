import { Injectable } from '@nestjs/common';
import { normalizePhone, primaryContact, type MatchReason } from '@vpm/email-parser';
import type {
  ContactDto,
  EquipmentLookupResponse,
  LookupItem,
  TicketWarningFlag,
} from '@vpm/shared';
import type { Db } from '../../../db/client.js';
import { EquipmentLookupService } from '../../m3-equipment/equipment-lookup.service.js';
import { EquipmentService } from '../../m3-equipment/equipment.service.js';
import type { ParsedEmailV1 } from './parsed-email.js';

export interface MatchOutcome {
  match: NonNullable<ParsedEmailV1['match']>;
  enrich: ParsedEmailV1['enrich'];
  warning_flags: TicketWarningFlag[];
}

type Enrichment = NonNullable<ParsedEmailV1['enrich']>;

/** D60: a mail only matches one device, and that device belongs to the customer of the template. */
function matchedDevice(
  found: EquipmentLookupResponse,
  customerId: number,
): { item: LookupItem } | { reason: MatchReason } {
  const [item] = found.items;
  if (found.result === 'KHONG_TIM_THAY' || item === undefined) {
    return { reason: 'KHONG_TIM_THAY_THIET_BI' };
  }
  if (found.result === 'NHIEU_KET_QUA') {
    return { reason: 'NHIEU_THIET_BI' };
  }
  return item.customer.id === customerId ? { item } : { reason: 'KHAC_KHACH_HANG' };
}

/** D59: the first person by `id` who has a valid number. */
function directoryContact(contacts: readonly ContactDto[]): Enrichment['contact'] {
  for (const person of [...contacts].sort((a, b) => a.id - b.id)) {
    for (const number of [person.mobile_phone, person.office_phone, person.home_phone]) {
      const phone = normalizePhone(number ?? '');
      if (phone !== null) {
        return { source: 'DANH_BA', name: person.name, phone };
      }
    }
  }
  return null;
}

@Injectable()
export class EmailMatchService {
  constructor(
    private readonly lookup: EquipmentLookupService,
    private readonly equipment: EquipmentService,
  ) {}

  /** Finds the device of an assignment mail by Terminal No. and collects what a ticket needs. */
  async match(
    tx: Db,
    input: { customerId: number; terminalNo: string; contacts: ParsedEmailV1['contacts'] },
  ): Promise<MatchOutcome> {
    const found = await this.lookup.lookup(2, input.terminalNo, undefined, tx);
    const device = matchedDevice(found, input.customerId);
    if ('reason' in device) {
      return {
        match: { result: found.result, no_type: 2, reason: device.reason },
        enrich: null,
        warning_flags: [],
      };
    }

    const { item } = device;
    const profile = await this.equipment.getSystemProfile(item.equipment_id, tx);
    const fromEmail = primaryContact(input.contacts);
    const contact: Enrichment['contact'] =
      fromEmail !== null && fromEmail.phone !== null
        ? { source: 'EMAIL', name: fromEmail.name, phone: fromEmail.phone }
        : directoryContact(profile.contacts);

    const flags: [boolean, TicketWarningFlag][] = [
      [found.result === 'KHONG_CON_SU_DUNG', 'MAY_KHONG_CON_SU_DUNG'],
      [contact === null, 'THIEU_LIEN_HE'],
      [item.sla_level === null, 'THIEU_MUC_SLA'],
      [item.branch === null, 'THIEU_CHI_NHANH'],
    ];
    return {
      match: { result: found.result, no_type: 2, reason: null },
      enrich: {
        equipment_id: item.equipment_id,
        station_id: item.station.id,
        branch_id: item.branch?.id ?? null,
        equipment_type: item.equipment_type,
        equipment_line: profile.equipment_line,
        sla_level_id: item.sla_level?.id ?? null,
        contact,
      },
      warning_flags: flags.flatMap(([applies, flag]) => (applies ? [flag] : [])),
    };
  }
}

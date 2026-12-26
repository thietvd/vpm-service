import { Injectable } from '@nestjs/common';
import { normalizePhone, primaryContact, type MatchReason } from '@vpm/email-parser';
import {
  normalizeText,
  type ContactDto,
  type EquipmentLookupResponse,
  type LookupItem,
  type TicketWarningFlag,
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

function chosenContact(
  source: 'EMAIL' | 'DANH_BA',
  name: string,
  phone: string,
): NonNullable<Enrichment['contact']> {
  return { source, name: normalizeText(name) ?? '', phone };
}

/**
 * D59: the first person by `id` who has a valid number. Only people of this customer: the device can
 * move to another customer, with other contacts, after `lookup` has read it.
 */
function directoryContact(
  contacts: readonly ContactDto[],
  customerId: number,
): Enrichment['contact'] {
  const people = contacts.filter((person) => person.customer_id === customerId);
  for (const person of people.sort((a, b) => a.id - b.id)) {
    for (const number of [person.mobile_phone, person.office_phone, person.home_phone]) {
      const phone = normalizePhone(number ?? '');
      if (phone !== null) {
        return chosenContact('DANH_BA', person.name, phone);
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
        ? chosenContact('EMAIL', fromEmail.name, fromEmail.phone)
        : directoryContact(profile.contacts, input.customerId);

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

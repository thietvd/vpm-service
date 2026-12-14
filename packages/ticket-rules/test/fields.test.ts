import { describe, expect, it } from 'vitest';
import { TICKET_TYPE } from '@vpm/shared';
import { missingCreateFields, missingProcessFields } from '../src/index.js';

describe('missingProcessFields', () => {
  it('returns all PROCESS_FIELDS in order when all are missing or blank', () => {
    expect(missingProcessFields({})).toEqual([
      'problem_description',
      'service_details',
      'fault_cause',
      'solution_status',
    ]);
    expect(
      missingProcessFields({
        problem_description: '',
        service_details: '   ',
        fault_cause: null,
        solution_status: '\t\n',
      }),
    ).toEqual(['problem_description', 'service_details', 'fault_cause', 'solution_status']);
  });

  it('returns only missing/whitespace fields in PROCESS_FIELDS order', () => {
    expect(
      missingProcessFields({
        problem_description: 'Kẹt tiền khay 1',
        service_details: '   ',
        fault_cause: 'THF',
        solution_status: '',
      }),
    ).toEqual(['service_details', 'solution_status']);
  });

  it('returns empty array when all process fields are non-empty', () => {
    expect(
      missingProcessFields({
        problem_description: 'Kẹt tiền khay 1',
        service_details: 'Vệ sinh cảm biến và kiểm tra lại',
        fault_cause: 'THF',
        solution_status: 'SWUP',
      }),
    ).toEqual([]);
  });
});

describe('missingCreateFields', () => {
  const validBase = {
    equipment_id: 10,
    station_id: 1,
    ticket_type: TICKET_TYPE.CORRECTIVE,
    fault_description: 'Máy báo lỗi đầu đọc thẻ',
    contact_name: 'Cán bộ chi nhánh 1',
    contact_phone: '09xx xxx 101',
    equipment_type: 'ATM',
    tower: null,
  };

  it('returns all required fields in order for empty manual input', () => {
    expect(missingCreateFields({}, { manual: true })).toEqual([
      'equipment_id',
      'station_id',
      'ticket_type',
      'fault_description',
      'contact_name',
    ]);
  });

  it('requires contact_name for manual create but not for email create', () => {
    expect(missingCreateFields({ ...validBase, contact_name: '   ' }, { manual: true })).toEqual([
      'contact_name',
    ]);
    expect(missingCreateFields({ ...validBase, contact_name: '   ' }, { manual: false })).toEqual(
      [],
    );
    expect(missingCreateFields({ ...validBase, contact_name: null }, { manual: true })).toEqual([
      'contact_name',
    ]);
    expect(
      missingCreateFields({ ...validBase, contact_name: undefined }, { manual: false }),
    ).toEqual([]);
  });

  it.each(['VTM', 'CDM', 'CRS', ' vtm ', 'cdm', 'crs'])(
    'requires tower for corrective ticket on %s',
    (equipmentType) => {
      expect(
        missingCreateFields(
          {
            ...validBase,
            equipment_type: equipmentType,
            ticket_type: TICKET_TYPE.CORRECTIVE,
            tower: null,
          },
          { manual: true },
        ),
      ).toEqual(['tower']);

      expect(
        missingCreateFields(
          {
            ...validBase,
            equipment_type: equipmentType,
            ticket_type: TICKET_TYPE.CORRECTIVE,
            tower: 'LEFT',
          },
          { manual: true },
        ),
      ).toEqual([]);
    },
  );

  it.each(['VTM', 'CDM', 'CRS'])(
    'does not require tower for preventive ticket on %s',
    (equipmentType) => {
      expect(
        missingCreateFields(
          {
            ...validBase,
            equipment_type: equipmentType,
            ticket_type: TICKET_TYPE.PREVENTIVE,
            tower: null,
          },
          { manual: true },
        ),
      ).toEqual([]);
    },
  );

  it('does not require tower for corrective ticket on ATM', () => {
    expect(
      missingCreateFields(
        {
          ...validBase,
          equipment_type: 'ATM',
          ticket_type: TICKET_TYPE.CORRECTIVE,
          tower: null,
        },
        { manual: true },
      ),
    ).toEqual([]);
  });

  it('checks all missing fields including tower in specified order', () => {
    expect(
      missingCreateFields(
        {
          equipment_id: null,
          station_id: undefined,
          ticket_type: TICKET_TYPE.CORRECTIVE,
          fault_description: '  ',
          contact_name: '',
          equipment_type: 'VTM',
          tower: null,
        },
        { manual: true },
      ),
    ).toEqual(['equipment_id', 'station_id', 'fault_description', 'contact_name', 'tower']);
  });
});

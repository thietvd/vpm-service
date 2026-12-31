import { isDeepStrictEqual } from 'node:util';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_CONFIG, TPBANK_TMS_TEMPLATE, processBatch } from '../src/index.js';
import type { InputMail } from '../src/types.js';

const FIELD_COLUMNS = Object.values(TPBANK_TMS_TEMPLATE.fields).map((f) => f.column);

function buildMail(opts: {
  file: string;
  atmName: string;
  referenceNo: string;
  problem: string;
  tower: string;
}): InputMail {
  const values: Record<string, string> = {
    'ATM ID': '00900031',
    'ATM NAME': opts.atmName,
    Address: '1 Test Street',
    Contact: 'Test Person - 0900000001 - test01@example.com',
    'Reference number': opts.referenceNo,
    'Start Date': '08-Dec-2026 08:00:00',
    Problem: opts.problem,
    Tower: opts.tower,
    Step: 'Assigned',
  };
  const headerCells = FIELD_COLUMNS.map((c) => `<td>&nbsp;${c}</td>`).join('');
  const valueCells = FIELD_COLUMNS.map((c) => `<td>&nbsp;${values[c] ?? ''}</td>`).join('');
  const html = `<html><body><p>Dear all</p><table><tr>${headerCells}</tr><tr>${valueCells}</tr></table></body></html>`;
  const raw = Buffer.from(
    [
      'From: TMS Sender <support.vhml@tpb.com.vn>',
      'To: alerts@example.com',
      `Subject: TPBank KPSC ${opts.atmName} 00900031`,
      'Date: Tue, 08 Dec 2026 08:01:00 +0700',
      'Authentication-Results: mx.example.com; spf=pass; dkim=pass; dmarc=pass',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      '',
      html,
    ].join('\r\n'),
    'utf8',
  );
  return { file: opts.file, raw };
}

describe('T376 tower inference for CDM', () => {
  it('T376-96 infers tower via tower_v1 for CDM mails when Tower cell is empty or mixed text', async () => {
    const mails: InputMail[] = [
      buildMail({
        file: '01-cdm-rule1.eml',
        atmName: 'CDM HN CHI NHANH 01',
        referenceNo: 'INC26120890000301',
        problem: 'Loi chung<br>Right',
        tower: '',
      }),
      buildMail({
        file: '02-cdm-rule2.eml',
        atmName: 'CDM HN CHI NHANH 01',
        referenceNo: 'INC26120890000302',
        problem: 'Dispenser - Hardware error',
        tower: '',
      }),
      buildMail({
        file: '03-cdm-default.eml',
        atmName: 'CDM HN CHI NHANH 01',
        referenceNo: 'INC26120890000303',
        problem: 'Card Reader - Error',
        tower: '',
      }),
      buildMail({
        file: '04-cdm-mixed.eml',
        atmName: 'CDM HN CHI NHANH 01',
        referenceNo: 'INC26120890000304',
        problem: 'Card Reader - Error',
        tower: 'Ghi chu khong ro',
      }),
      buildMail({
        file: '05-cdm-explicit.eml',
        atmName: 'CDM HN CHI NHANH 01',
        referenceNo: 'INC26120890000305',
        problem: 'Card Reader - Error',
        tower: 'Right',
      }),
      buildMail({
        file: '06-vtm-control.eml',
        atmName: 'VTM HN CHI NHANH 01',
        referenceNo: 'INC26120890000306',
        problem: 'Dispenser - Hardware error',
        tower: '',
      }),
    ];

    const outcomes = await processBatch(mails, TPBANK_TMS_CONFIG);
    const actual = outcomes.map((o) => ({
      machineType: o.table.machineType,
      tower: o.tower,
    }));

    expectSafe(
      isDeepStrictEqual(actual, [
        {
          machineType: 'CDM',
          tower: {
            tower: 'RIGHT',
            towerNote: null,
            towerInferred: true,
            towerRawKind: 'EMPTY',
            towerKey: '',
          },
        },
        {
          machineType: 'CDM',
          tower: {
            tower: 'RIGHT',
            towerNote: null,
            towerInferred: true,
            towerRawKind: 'EMPTY',
            towerKey: '',
          },
        },
        {
          machineType: 'CDM',
          tower: {
            tower: 'LEFT',
            towerNote: null,
            towerInferred: true,
            towerRawKind: 'EMPTY',
            towerKey: '',
          },
        },
        {
          machineType: 'CDM',
          tower: {
            tower: 'LEFT',
            towerNote: 'Ghi chu khong ro',
            towerInferred: true,
            towerRawKind: 'MIXED_TEXT',
            towerKey: 'Ghi chu khong ro',
          },
        },
        {
          machineType: 'CDM',
          tower: {
            tower: 'RIGHT',
            towerNote: null,
            towerInferred: false,
            towerRawKind: 'EXACT',
            towerKey: 'Right',
          },
        },
        {
          machineType: 'VTM',
          tower: {
            tower: 'RIGHT',
            towerNote: null,
            towerInferred: true,
            towerRawKind: 'EMPTY',
            towerKey: '',
          },
        },
      ]),
      'T376-96: CDM tower inference does not match expected tower_v1 results',
    );
  });
});

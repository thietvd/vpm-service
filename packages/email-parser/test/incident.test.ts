import type { TmsStep } from '@vpm/shared';
import { describe, expect, it } from 'vitest';
import { replayIncident, type IncidentMail, type IncidentStep } from '../src/incident.js';
import type { Lifecycle } from '../src/types.js';

function mail(
  key: string,
  receivedAt: number,
  step: TmsStep,
  overrides: Partial<IncidentMail> = {},
): IncidentMail {
  return {
    key,
    receivedAt,
    headerDate: receivedAt,
    step,
    problemKey: 'Dispenser - Error',
    towerKey: 'Left',
    isReviewFault: false,
    missingFields: false,
    blocked: false,
    ...overrides,
  };
}

function step(
  key: string,
  lifecycle: Lifecycle,
  headKey: string | null,
  afterClose = false,
): IncidentStep {
  return { key, lifecycle, headKey, afterClose };
}

const TMS_ONLY_STEPS = ['Arrived', 'Pending Arrival', 'Close'] as const;

describe('replayIncident order', () => {
  const mails = [
    mail('a', 1, 'Assigned'),
    mail('b', 2, 'Arrived'),
    mail('c', 3, 'Assigned', { problemKey: 'Card Reader - Error' }),
    mail('d', 4, 'Close'),
  ];
  const [a, b, c, d] = mails as [IncidentMail, IncidentMail, IncidentMail, IncidentMail];

  it.each([
    ['received order', [a, b, c, d]],
    ['reversed', [d, c, b, a]],
    ['shuffled', [c, a, d, b]],
  ])('T05-01 gives the same result for input in %s', (_name, input) => {
    expect(replayIncident(input)).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'TMS_ARRIVED', 'a'),
      step('c', 'CAP_NHAT_GUI_LAI', 'a'),
      step('d', 'DONG_TMS', 'a'),
    ]);
  });

  it('T05-01 breaks a receivedAt tie by comparing keys as plain strings', () => {
    // 'B' < 'a' by code unit, while a locale-aware comparison puts 'a' first.
    const want = [step('B', 'TMS_KHONG_KHOP', 'a'), step('a', 'TAO_MOI', 'a')];
    const assigned = mail('a', 1, 'Assigned');
    const close = mail('B', 1, 'Close');

    expect(replayIncident([assigned, close])).toEqual(want);
    expect(replayIncident([close, assigned])).toEqual(want);
  });

  it('does not change the input array or its mails', () => {
    const input = [d, c, b, a].map((m) => Object.freeze({ ...m }));
    const before = structuredClone(input);

    replayIncident(Object.freeze(input));

    expect(input).toEqual(before);
  });

  it('returns no step for no mail', () => {
    expect(replayIncident([])).toEqual([]);
  });
});

describe('replayIncident before the first assignment', () => {
  it('gives TMS_KHONG_KHOP and no headKey while no assignment has arrived', () => {
    const mails = TMS_ONLY_STEPS.map((s, i) => mail(s, i, s));

    expect(replayIncident(mails)).toEqual(
      TMS_ONLY_STEPS.map((s) => step(s, 'TMS_KHONG_KHOP', null)),
    );
  });

  it.each(['Assigned', 'In Progress'] as const)('takes %s as the first assignment', (first) => {
    expect(replayIncident([mail('a', 1, first)])).toEqual([step('a', 'TAO_MOI', 'a')]);
    expect(replayIncident([mail('a', 1, first, { isReviewFault: true })])).toEqual([
      step('a', 'LOAI_LOI_CAN_DUYET', 'a'),
    ]);
    // A missing field is checked before the review rules.
    expect(
      replayIncident([mail('a', 1, first, { isReviewFault: true, missingFields: true })]),
    ).toEqual([step('a', 'THIEU_TRUONG_BAT_BUOC', 'a')]);
  });
});

describe('replayIncident while the first assignment waits', () => {
  it('T05-02 makes every later mail of a D10 incident wait', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned', { isReviewFault: true }),
        mail('b', 2, 'Assigned', { isReviewFault: true }),
        mail('c', 3, 'Arrived'),
        mail('d', 4, 'Pending Arrival'),
        mail('e', 5, 'Close'),
        mail('f', 6, 'Assigned', { missingFields: true }),
      ]),
    ).toEqual([
      step('a', 'LOAI_LOI_CAN_DUYET', 'a'),
      step('b', 'GAN_CHO', 'a'),
      step('c', 'GAN_CHO', 'a'),
      step('d', 'GAN_CHO', 'a'),
      step('e', 'GAN_CHO', 'a'),
      step('f', 'GAN_CHO', 'a', true),
    ]);
  });

  it('T05-03 makes later mails wait when the first assignment is blocked', () => {
    expect(
      replayIncident([mail('a', 1, 'Assigned', { blocked: true }), mail('b', 2, 'Close')]),
    ).toEqual([step('a', 'TAO_MOI', 'a'), step('b', 'GAN_CHO', 'a')]);
  });

  it.each<[string, Partial<IncidentMail>, Lifecycle]>([
    ['misses a field', { missingFields: true }, 'THIEU_TRUONG_BAT_BUOC'],
    ['needs review', { isReviewFault: true }, 'LOAI_LOI_CAN_DUYET'],
    ['is blocked', { blocked: true }, 'TAO_MOI'],
  ])('keeps every kind of mail waiting when the head %s', (_name, head, headLifecycle) => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned', head),
        mail('b', 2, 'In Progress', { problemKey: 'Card Reader - Error' }),
        mail('c', 3, 'Assigned', { isReviewFault: true }),
        mail('d', 4, 'Assigned', { missingFields: true }),
        mail('e', 5, 'Arrived'),
        mail('f', 6, 'Pending Arrival'),
        mail('g', 7, 'Close'),
      ]),
    ).toEqual([
      step('a', headLifecycle, 'a'),
      ...['b', 'c', 'd', 'e', 'f', 'g'].map((key) => step(key, 'GAN_CHO', 'a')),
    ]);
  });
});

describe('replayIncident after the first assignment', () => {
  it('maps each TMS step to its own lifecycle', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        ...TMS_ONLY_STEPS.map((s, i) => mail(s, i + 2, s)),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('Arrived', 'TMS_ARRIVED', 'a'),
      step('Pending Arrival', 'TMS_PENDING_ARRIVAL', 'a'),
      step('Close', 'DONG_TMS', 'a'),
    ]);
  });

  it('T05-06 compares with the latest assignment, not the first', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Assigned', { towerKey: 'Right' }),
        mail('c', 3, 'In Progress', { towerKey: 'Right' }),
        mail('d', 4, 'Assigned'),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'CAP_NHAT_GUI_LAI', 'a'),
      step('c', 'BO_TRUNG', 'a'),
      step('d', 'CAP_NHAT_GUI_LAI', 'a'),
    ]);
  });

  it('sees a resend that only drops a later Problem line', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned', { problemKey: 'Dispenser - Error\nLeft' }),
        mail('b', 2, 'Assigned', { problemKey: 'Dispenser - Error' }),
      ]),
    ).toEqual([step('a', 'TAO_MOI', 'a'), step('b', 'CAP_NHAT_GUI_LAI', 'a')]);
  });

  it('sees a resend that only empties Tower', () => {
    expect(
      replayIncident([mail('a', 1, 'Assigned'), mail('b', 2, 'Assigned', { towerKey: '' })]),
    ).toEqual([step('a', 'TAO_MOI', 'a'), step('b', 'CAP_NHAT_GUI_LAI', 'a')]);
  });

  it('T05-13 does not compare later resends with one that misses a field', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Assigned', { missingFields: true, problemKey: 'Card Reader - Error' }),
        mail('c', 3, 'Assigned'),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'THIEU_TRUONG_BAT_BUOC', 'a'),
      step('c', 'BO_TRUNG', 'a'),
    ]);
  });

  it('treats a review fault like any other resend, which then becomes the latest one', () => {
    const review = { isReviewFault: true, problemKey: 'Laser Printer - Jammed' };
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Assigned', review),
        mail('c', 3, 'Assigned', review),
        mail('d', 4, 'Close'),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'CAP_NHAT_GUI_LAI', 'a'),
      step('c', 'BO_TRUNG', 'a'),
      step('d', 'DONG_TMS', 'a'),
    ]);
  });

  it('ignores blocked on a resend', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Assigned', { blocked: true }),
        mail('c', 3, 'Arrived'),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'BO_TRUNG', 'a'),
      step('c', 'TMS_ARRIVED', 'a'),
    ]);
  });
});

describe('replayIncident afterClose', () => {
  it('T05-04 links a Close received before the first assignment and still counts it', () => {
    expect(
      replayIncident([mail('a', 1, 'Close'), mail('b', 2, 'Assigned'), mail('c', 3, 'Assigned')]),
    ).toEqual([
      step('a', 'TMS_KHONG_KHOP', 'b'),
      step('b', 'TAO_MOI', 'b', true),
      step('c', 'CAP_NHAT_GUI_LAI', 'b', true),
    ]);
  });

  it.each<[string, number, Lifecycle, boolean]>([
    ['before', 4, 'BO_TRUNG', false],
    ['at the same time as', 5, 'BO_TRUNG', false],
    ['after', 6, 'CAP_NHAT_GUI_LAI', true],
  ])(
    'T05-05 a resend received after Close but sent %s it',
    (_name, headerDate, lifecycle, afterClose) => {
      expect(
        replayIncident([
          mail('a', 1, 'Assigned'),
          mail('b', 7, 'Close', { headerDate: 5 }),
          mail('c', 8, 'Assigned', { headerDate }),
        ]),
      ).toEqual([
        step('a', 'TAO_MOI', 'a'),
        step('b', 'DONG_TMS', 'a'),
        step('c', lifecycle, 'a', afterClose),
      ]);
    },
  );

  it.each([
    ['first', 5, 9],
    ['last', 9, 5],
  ])('uses the earliest sent Close when it is received %s', (_name, firstSent, secondSent) => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 10, 'Close', { headerDate: firstSent }),
        mail('c', 11, 'Close', { headerDate: secondSent }),
        mail('d', 12, 'Assigned', { headerDate: 7 }),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'DONG_TMS', 'a'),
      step('c', 'DONG_TMS', 'a'),
      step('d', 'CAP_NHAT_GUI_LAI', 'a', true),
    ]);
  });

  it('falls back to receivedAt when headerDate is missing', () => {
    const resendAfter = (closeSent: number | null, resendSent: number | null) =>
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 5, 'Close', { headerDate: closeSent }),
        mail('c', 8, 'Assigned', { headerDate: resendSent }),
      ])[2];

    expect(resendAfter(6, null)).toEqual(step('c', 'CAP_NHAT_GUI_LAI', 'a', true));
    expect(resendAfter(9, null)).toEqual(step('c', 'BO_TRUNG', 'a'));
    expect(resendAfter(null, 6)).toEqual(step('c', 'CAP_NHAT_GUI_LAI', 'a', true));
    expect(resendAfter(null, 4)).toEqual(step('c', 'BO_TRUNG', 'a'));
  });

  it('keeps THIEU_TRUONG_BAT_BUOC for a resend after Close that misses a field', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Close'),
        mail('c', 3, 'Assigned', { missingFields: true }),
      ]),
    ).toEqual([
      step('a', 'TAO_MOI', 'a'),
      step('b', 'DONG_TMS', 'a'),
      step('c', 'THIEU_TRUONG_BAT_BUOC', 'a', true),
    ]);
  });

  it('does not count Arrived or Pending Arrival as a Close', () => {
    expect(
      replayIncident([
        mail('a', 1, 'Assigned'),
        mail('b', 2, 'Arrived'),
        mail('c', 3, 'Pending Arrival'),
        mail('d', 4, 'Assigned'),
      ]).at(-1),
    ).toEqual(step('d', 'BO_TRUNG', 'a'));
  });
});

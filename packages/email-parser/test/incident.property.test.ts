import type { TmsStep } from '@vpm/shared';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { replayIncident, type IncidentMail } from '../src/incident.js';

const SEED = 20270101;
const NUM_RUNS = 500;
const KEYS = ['K1', 'k1', 'K2', 'k2', 'K3', 'k3', 'K4', 'k4'] as const;
const STEPS: readonly TmsStep[] = [
  'Assigned',
  'In Progress',
  'Arrived',
  'Pending Arrival',
  'Close',
];

function isAssignment(step: TmsStep): boolean {
  return step === 'Assigned' || step === 'In Progress';
}

function compareCanonical(a: IncidentMail, b: IncidentMail): number {
  if (a.receivedAt !== b.receivedAt) {
    return a.receivedAt - b.receivedAt;
  }
  if (a.key < b.key) {
    return -1;
  }
  if (a.key > b.key) {
    return 1;
  }
  return 0;
}

const MAILS: fc.Arbitrary<IncidentMail[]> = fc
  .shuffledSubarray([...KEYS], { minLength: 1, maxLength: 8 })
  .chain((keys) =>
    fc.tuple(
      ...keys.map((key) =>
        fc.record({
          key: fc.constant(key),
          receivedAt: fc.integer({ min: 1, max: 3 }),
          headerDate: fc.option(fc.integer({ min: 1, max: 3 })),
          step: fc.constantFrom<TmsStep>(...STEPS),
          problemKey: fc.constantFrom('P1', 'P2'),
          towerKey: fc.constantFrom('T1', 'T2'),
          isReviewFault: fc.boolean(),
          missingFields: fc.boolean(),
          blocked: fc.boolean(),
        }),
      ),
    ),
  );

const SHUFFLED_PAIR = MAILS.chain((mails) =>
  fc.tuple(
    fc.constant(mails),
    fc.shuffledSubarray(mails, { minLength: mails.length, maxLength: mails.length }),
  ),
);

describe('replayIncident properties (FR-M5-07)', () => {
  it('T07-11 produces identical IncidentStep array regardless of input order', async () => {
    await fc.assert(
      fc.property(SHUFFLED_PAIR, ([mails, shuffled]) => {
        expect(replayIncident(shuffled)).toEqual(replayIncident(mails));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-12 emits one step per mail in canonical (receivedAt, code-unit key) order', async () => {
    await fc.assert(
      fc.property(MAILS, (mails) => {
        const result = replayIncident(mails);
        const expectedKeys = [...mails].sort(compareCanonical).map((m) => m.key);
        expect(result.map((s) => s.key)).toEqual(expectedKeys);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-13 sets headKey of every step to first canonical assignment or null (D57)', async () => {
    await fc.assert(
      fc.property(MAILS, (mails) => {
        const canonical = [...mails].sort(compareCanonical);
        const firstAssignment = canonical.find((m) => isAssignment(m.step)) ?? null;
        const expectedHeadKey = firstAssignment ? firstAssignment.key : null;
        const result = replayIncident(mails);
        expect(result).toHaveLength(mails.length);
        for (const step of result) {
          expect(step.headKey).toBe(expectedHeadKey);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-14 does not mutate input array or mail objects', async () => {
    await fc.assert(
      fc.property(MAILS, (mails) => {
        const before = mails.map((m) => ({ ...m }));
        const frozen = Object.freeze(mails.map((m) => Object.freeze({ ...m })));
        expect(() => replayIncident(frozen)).not.toThrow();
        expect(frozen).toEqual(before);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('generators cover all required boundary categories at least 5 times', async () => {
    const pairSample = await fc.sample(SHUFFLED_PAIR, { seed: SEED, numRuns: NUM_RUNS });
    let pairFirstTwoTieReversed = 0;
    let pairEarliestTieReversed = 0;
    for (const [mails] of pairSample) {
      const [m0, m1] = mails;
      if (m0 && m1 && m0.receivedAt === m1.receivedAt && m0.key > m1.key) {
        pairFirstTwoTieReversed++;
      }
      const minTime = Math.min(...mails.map((m) => m.receivedAt));
      const [e0, e1] = mails.filter((m) => m.receivedAt === minTime);
      if (e0 && e1 && e0.key > e1.key) {
        pairEarliestTieReversed++;
      }
    }
    expect(pairFirstTwoTieReversed).toBeGreaterThanOrEqual(5);
    expect(pairEarliestTieReversed).toBeGreaterThanOrEqual(5);

    const mailSample = await fc.sample(MAILS, { seed: SEED, numRuns: NUM_RUNS });
    let firstTwoTieReversed = 0;
    let earliestTieReversed = 0;
    let singleMail = 0;
    let eightMails = 0;
    let twoAssignsSameTimeReversedKey = 0;
    let noAssignment = 0;
    let stepBeforeAssignment = 0;

    for (const mails of mailSample) {
      if (mails.length === 1) singleMail++;
      if (mails.length === 8) eightMails++;
      const [m0, m1] = mails;
      if (m0 && m1 && m0.receivedAt === m1.receivedAt && m0.key > m1.key) {
        firstTwoTieReversed++;
      }
      const minTime = Math.min(...mails.map((m) => m.receivedAt));
      const [e0, e1] = mails.filter((m) => m.receivedAt === minTime);
      if (e0 && e1 && e0.key > e1.key) {
        earliestTieReversed++;
      }

      const assignments = mails.filter((m) => isAssignment(m.step));
      if (assignments.length === 0) {
        noAssignment++;
      } else {
        const minAssignTime = Math.min(...assignments.map((m) => m.receivedAt));
        const [a0, a1] = assignments.filter((m) => m.receivedAt === minAssignTime);
        if (a0 && a1 && a0.key > a1.key) {
          twoAssignsSameTimeReversedKey++;
        }
        const canonical = [...mails].sort(compareCanonical);
        const firstAssignIdx = canonical.findIndex((m) => isAssignment(m.step));
        if (firstAssignIdx > 0) {
          stepBeforeAssignment++;
        }
      }
    }

    expect(firstTwoTieReversed).toBeGreaterThanOrEqual(5);
    expect(earliestTieReversed).toBeGreaterThanOrEqual(5);
    expect(singleMail).toBeGreaterThanOrEqual(5);
    expect(eightMails).toBeGreaterThanOrEqual(5);
    expect(twoAssignsSameTimeReversedKey).toBeGreaterThanOrEqual(5);
    expect(noAssignment).toBeGreaterThanOrEqual(5);
    expect(stepBeforeAssignment).toBeGreaterThanOrEqual(5);
  });
});

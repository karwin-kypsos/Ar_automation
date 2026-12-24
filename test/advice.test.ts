import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate, interpret } from '../src/advice/model.ts';

test('Delay estimates use the risk set and withhold unsupported medians', () => {
  const paid = (days: number) => ({ settled: true, days });
  const open = (days: number) => ({ settled: false, days });
  assert.equal(estimate([paid(4)]).lateRiskPercent, null);
  assert.deepEqual(estimate([paid(0), open(1), paid(3), paid(5), paid(7)]), {
    sampleSize: 5,
    lateCount: 4,
    stillOpen: 1,
    lateRiskPercent: 80,
    medianDelayDays: 5,
  });
  assert.equal(
    estimate([open(10), paid(1), open(7), open(6), open(3)]).medianDelayDays,
    null,
  );
  assert.equal(
    estimate([paid(0), paid(0), paid(0), open(0), open(1)]).medianDelayDays,
    0,
  );
});
test('English questions accept one dashboard metric and reject unsupported qualifiers', () => {
  const cases = [
    ['How much is outstanding?', 'outstandingMinor', null],
    ['Show me our overdue balance', 'overdueMinor', null],
    ['How many invoices are overdue?', 'overdueCount', null],
    ['unapplied cash', 'unappliedMinor', null],
    ['What is the DSO over the last 15 days?', 'dsoDays', 15],
    ['what is our collection rate?', 'collectionPercent', 30],
    ['How much did we receive in the last 7 days?', 'windowReceiptsMinor', 7],
    ['Sales for the past 90 days', 'windowSalesMinor', 90],
  ] as const;
  for (const [input, metric, days] of cases)
    assert.deepEqual(interpret(input), { metric, days });
  for (const input of [
    'DSO last 0 days',
    'Sales last 367 days',
    'DSO and sales',
    'overdue last 3 days',
    'sales for Bob',
    'delete invoices',
    'send reminders',
  ])
    assert.equal(interpret(input), null);
});

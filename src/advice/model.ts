// End-of-day observations. Unpaid invoices contribute time at risk until
// yesterday, never a fabricated settlement on today's date.
export type Observation = { days: number; settled: boolean };
export function estimate(history: Observation[]) {
  const sampleSize = history.length;
  const lateCount = history.filter((x) => !x.settled || x.days > 0).length;
  const evidence = {
    sampleSize,
    lateCount,
    stillOpen: history.filter((x) => !x.settled).length,
  };
  if (sampleSize < 5)
    return { ...evidence, lateRiskPercent: null, medianDelayDays: null };
  // Kaplan-Meier median. Apply settlements before removing same-day censorings.
  const groups = new Map<number, { paid: number; open: number }>();
  for (const { days, settled } of history) {
    const row = groups.get(days) ?? { paid: 0, open: 0 };
    if (settled) row.paid++;
    else row.open++;
    groups.set(days, row);
  }
  let atRisk = sampleSize,
    survival = 1;
  let medianDelayDays: number | null = null;
  for (const days of [...groups.keys()].sort((a, b) => a - b)) {
    const { paid, open } = groups.get(days)!;
    survival *= (atRisk - paid) / atRisk;
    if (survival <= 0.5 + Number.EPSILON) {
      medianDelayDays = days;
      break;
    }
    atRisk -= paid + open;
  }
  return {
    ...evidence,
    lateRiskPercent: Math.round((100 * lateCount) / sampleSize),
    medianDelayDays,
  };
}

// Recognize a single reporting intent. Unsupported qualifiers must not
// silently produce a different financial result.
const intents = [
  [
    'outstandingMinor',
    /^(?:total )?(?:outstanding(?: balance| amount)?|receivables|owed to us|do customers owe us|are we owed)$/,
  ],
  ['overdueMinor', /^(?:total )?(?:overdue|past due)(?: balance| amount)?$/],
  [
    'overdueCount',
    /^(?:how many )?(?:overdue invoices|invoices are (?:overdue|past due))$/,
  ],
  ['unappliedMinor', /^(?:unapplied|unallocated)(?: cash| payments| amount)?$/],
  [
    'windowReceiptsMinor',
    /^(?:cash received|receipts|have we received|did we receive|did we collect|payments received)$/,
  ],
  ['windowSalesMinor', /^(?:sales|invoiced|did we invoice)$/],
  ['dsoDays', /^(?:dso|days sales outstanding)$/],
  ['collectionPercent', /^collection (?:rate|percentage)$/],
] as const;
export function interpret(input: string) {
  const text = input
    .trim()
    .toLowerCase()
    .replace(/[?.]$/, '')
    .replace(/\s+/g, ' ');
  const window = text.match(
    / (?:in |over |for )?(?:the )?(?:last|past) (\d{1,3}) days?$/,
  );
  const days = window ? Number(window[1]) : 30;
  const phrase = (window ? text.slice(0, window.index) : text)
    .replace(/^(?:what is|what's|show me|show|how much)(?: is)? /, '')
    .replace(/^(?:the |our )/, '');
  const metric = intents.find(([, pattern]) => pattern.test(phrase))?.[0];
  if (!metric || days < 1 || days > 366) return null;
  const period =
    metric.startsWith('window') ||
    metric === 'dsoDays' ||
    metric === 'collectionPercent';
  if (window && !period) return null;
  return { metric, days: period ? days : null };
}

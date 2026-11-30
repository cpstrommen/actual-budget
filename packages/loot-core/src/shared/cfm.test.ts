import { describe, expect, it } from 'vitest';

import type {
  CfmAccountClassification,
  CfmAnnualPlan,
  CfmAsset,
  CfmForecastEvent,
  CfmLedgerTransaction,
  CfmObligation,
  CfmRecord,
  CfmSettlement,
} from '#types/models/cfm';

import {
  allocateAnnualPlan,
  assertCfmDate,
  buildBalanceSheet,
  cfmBankSyncTimestamp,
  getAccountBalances,
  getAnnualPlanPerformance,
  getAnnualPlanSeries,
  getAnnualPlanTotals,
  getAssetDisplayBalance,
  getAssetSourceAverage,
  getAssetValuation,
  getCfmRecords,
  getObligationStatus,
  normalizeCfmValuationUrl,
  projectLiquidity,
  validateCfmRecord,
} from './cfm';

const currency = 'USD';
const classification: CfmAccountClassification = {
  accountId: 'checking',
  effectiveDate: '2026-01-01',
  kind: 'cash',
  currency,
  isLiquid: true,
};
const annual: CfmAnnualPlan = {
  year: 2026,
  categoryId: 'food',
  amount: 120000,
  currency,
  revision: 1,
};
const car: CfmAsset = {
  accountId: 'car',
  name: 'Car',
  acquisitionDate: '2026-01-01',
  acquisitionValue: 120000,
  currency,
  policy: {
    effectiveDate: '2026-01-01',
    method: 'straight-line',
    usefulLifeMonths: 12,
    residualValue: 0,
  },
};
const obligation: CfmObligation = {
  accountId: 'ar',
  direction: 'receivable',
  counterparty: 'Friend',
  amount: 10000,
  currency,
  date: '2026-01-01',
  dueDate: '2026-02-01',
};
function settlement(id: string, data: CfmSettlement): CfmRecord<CfmSettlement> {
  return { id, kind: 'settlement', data, updatedAt: `${data.date}T12:00:00Z` };
}
function tx(
  id: string,
  account: string,
  date: string,
  amount: number,
  fields: Partial<CfmLedgerTransaction> = {},
): CfmLedgerTransaction {
  return { id, account, date, amount, ...fields };
}

const cashAccounts = [
  { id: 'checking', name: 'Checking' },
  { id: 'savings', name: 'Savings' },
];
const liquidClasses = [
  classification,
  { ...classification, accountId: 'savings' },
];
const opening = [tx('open', 'checking', '2026-01-01', 100000)];

it('reads native bank refresh timestamps and ISO imports without treating an epoch string as fresh forever', () => {
  const timestamp = Date.parse('2026-10-31T12:00:00Z');
  expect(cfmBankSyncTimestamp(String(timestamp))).toBe(timestamp);
  expect(cfmBankSyncTimestamp('2026-10-31T12:00:00Z')).toBe(timestamp);
  expect(cfmBankSyncTimestamp('invalid')).toBe(0);
});
it('deducts an explicit card payment once against several charges in the same cycle', () => {
  const card: CfmAccountClassification = {
    ...classification,
    accountId: 'card',
    kind: 'credit-card',
    isLiquid: false,
    statementDay: 15,
    paymentDay: 10,
    paymentAccountId: 'checking',
  };
  const result = projectLiquidity({
    accounts: [...cashAccounts, { id: 'card', name: 'Card' }],
    classifications: [...liquidClasses, card],
    transactions: opening,
    events: [
      {
        id: 'charge-1',
        date: '2026-01-02',
        accountId: 'card',
        amount: -10000,
        currency,
        source: 'schedule',
      },
      {
        id: 'charge-2',
        date: '2026-01-03',
        accountId: 'card',
        amount: -20000,
        currency,
        source: 'schedule',
      },
      {
        id: 'part-payment',
        date: '2026-02-10',
        accountId: 'checking',
        transferAccountId: 'card',
        amount: -5000,
        currency,
        source: 'schedule',
      },
    ],
    startDate: '2026-01-01',
    endDate: '2026-02-28',
    currency,
  });
  expect(result.closingLiquidity).toBe(70000);
  expect(result.daily.find(row => row.date === '2026-02-10')?.outflows).toBe(
    30000,
  );
});

function forecast(events: CfmForecastEvent[] = []) {
  return projectLiquidity({
    accounts: cashAccounts,
    classifications: liquidClasses,
    transactions: opening,
    events,
    currency,
    startDate: '2026-01-01',
    endDate: '2026-03-31',
  });
}

describe('CFM ledger and annual plans', () => {
  it('rejects impossible dates and currency mixing instead of coercing them', () => {
    expect(() => assertCfmDate('2026-02-29')).toThrow();
    expect(() => assertCfmDate('2026-13-01')).toThrow();
    expect(() => assertCfmDate('2026-01-01T12:00:00Z')).toThrow();
    expect(() => assertCfmDate('2024-02-29')).not.toThrow();
    expect(() =>
      buildBalanceSheet({
        accounts: cashAccounts,
        transactions: opening,
        classifications: [{ ...classification, currency: 'EUR' }],
        asOf: '2026-01-01',
        currency,
      }),
    ).toThrow(/combine/);
  });

  it('preserves signed as-of balances, split parents, uncleared and future transactions correctly', () => {
    const transactions = [
      tx('open', 'checking', '2026-01-01', 100000),
      tx('parent', 'checking', '2026-01-10', -40000, { is_parent: true }),
      tx('personal', 'checking', '2026-01-10', -10000, {
        is_child: true,
        parent_id: 'parent',
        category: 'food',
      }),
      tx('shared', 'checking', '2026-01-10', -30000, {
        is_child: true,
        parent_id: 'parent',
      }),
      tx('uncleared', 'checking', '2026-01-20', -5000, { cleared: false }),
      tx('future', 'checking', '2026-02-01', -10000),
      tx('deleted', 'checking', '2026-01-01', 20000, { tombstone: true }),
    ];
    expect(getAccountBalances(transactions, '2026-01-31')).toEqual({
      checking: 55000,
    });
    expect(getAccountBalances(transactions, '2026-02-01')).toEqual({
      checking: 45000,
    });
    expect(
      getAnnualPlanPerformance(annual, transactions, '2026-01-31').actualYtd,
    ).toBe(10000);
  });

  it('allocates every cent exactly and uses deterministic largest remainders', () => {
    expect(allocateAnnualPlan({ ...annual, amount: 100 })).toEqual([
      9, 9, 9, 9, 8, 8, 8, 8, 8, 8, 8, 8,
    ]);
    expect(
      allocateAnnualPlan({
        ...annual,
        amount: 100,
        allocationMethod: 'weighted',
        monthlyWeights: [1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      }),
    ).toEqual([33, 67, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(() =>
      allocateAnnualPlan({ ...annual, monthlyAmounts: [1, 2] }),
    ).toThrow(/twelve/);
    expect(() =>
      allocateAnnualPlan({ ...annual, monthlyAmounts: Array(12).fill(1) }),
    ).toThrow(/sum/);
    expect(() => allocateAnnualPlan({ ...annual, amount: 0.1 })).toThrow(
      /integer/,
    );
  });

  it('keeps a November insurance payment out of earlier expected spending', () => {
    const insurance = {
      ...annual,
      amount: 20000,
      categoryId: 'insurance',
      datedAmounts: [{ date: '2026-11-15', amount: 20000 }],
    };
    expect(
      getAnnualPlanPerformance(insurance, [], '2026-10-31').expectedYtd,
    ).toBe(0);
    expect(
      getAnnualPlanPerformance(insurance, [], '2026-11-14').expectedYtd,
    ).toBe(0);
    expect(
      getAnnualPlanPerformance(insurance, [], '2026-11-15').expectedYtd,
    ).toBe(20000);
    expect(allocateAnnualPlan(insurance)[10]).toBe(20000);
  });

  it('compares YTD using leap-day proration, refunds, transfers and plan revision', () => {
    const plan = { ...annual, year: 2024, revision: 3 };
    const transactions = [
      tx('expense', 'checking', '2024-01-01', -16000, { category: 'food' }),
      tx('refund', 'checking', '2024-02-01', 1000, { category: 'food' }),
      tx('transfer', 'checking', '2024-02-01', -3000, {
        category: 'food',
        transfer_id: 'other',
      }),
    ];
    const result = getAnnualPlanPerformance(plan, transactions, '2024-02-15');
    expect(result.expectedYtd).toBe(10000 + Math.round((10000 * 15) / 29));
    expect(result.actualYtd).toBe(15000);
    expect(result.variance).toBe(15000 - result.expectedYtd);
    expect(result.remaining).toBe(105000);
    expect(result.revision).toBe(3);
    expect(
      getAnnualPlanPerformance(plan, transactions, '2023-12-31').actualYtd,
    ).toBe(0);
    expect(
      getAnnualPlanPerformance(plan, transactions, '2024-02-15', 'full-month')
        .expectedYtd,
    ).toBe(20000);
  });
});

describe('CFM valuation policies and balance sheets', () => {
  it('depreciates monthly to residual without changing past observations and ends at disposal', () => {
    expect(getAssetValuation(car, '2025-12-31').value).toBe(0);
    expect(getAssetValuation(car, '2026-02-01').value).toBe(110000);
    expect(getAssetValuation(car, '2026-07-01').value).toBe(60000);
    expect(getAssetValuation(car, '2028-01-01').value).toBe(0);
    expect(
      getAssetValuation({ ...car, disposalDate: '2026-07-01' }, '2026-07-01')
        .source,
    ).toBe('disposed');
  });

  it('compounds annual rates and applies manual overrides from their effective date', () => {
    const asset: CfmAsset = {
      ...car,
      policy: {
        effectiveDate: '2026-01-01',
        method: 'fixed-rate',
        annualRateBasisPoints: 1000,
        postingFrequency: 'annually',
      },
      observations: [
        {
          id: 'quote',
          date: '2027-01-01',
          value: 150000,
          recordedAt: '2027-01-02T12:00:00Z',
          source: 'appraisal',
        },
      ],
    };
    expect(getAssetValuation(asset, '2026-12-31').value).toBe(120000);
    expect(getAssetValuation(asset, '2027-01-01')).toMatchObject({
      value: 150000,
      source: 'observed',
      observationId: 'quote',
    });
    expect(getAssetValuation(asset, '2028-01-01').value).toBe(165000);
    expect(
      getAssetValuation({ ...asset, observations: [] }, '2027-01-01').value,
    ).toBe(132000);
  });

  it('preserves historical policy revisions and honors irregular schedules on the exact date', () => {
    const asset: CfmAsset = {
      ...car,
      policyHistory: [{ effectiveDate: '2026-01-01', method: 'manual' }],
      policy: {
        effectiveDate: '2026-07-01',
        method: 'schedule',
        schedule: [
          { date: '2026-07-15', amount: 90000 },
          { date: '2026-09-03', amount: 80000 },
        ],
      },
    };
    expect(getAssetValuation(asset, '2026-06-30').value).toBe(120000);
    expect(getAssetValuation(asset, '2026-07-14').value).toBe(120000);
    expect(getAssetValuation(asset, '2026-07-15').value).toBe(90000);
    expect(getAssetValuation(asset, '2026-09-03').value).toBe(80000);
  });

  it('uses ledger values once and keeps gross property, debt and net equity separate', () => {
    const sheet = buildBalanceSheet({
      accounts: [
        ...cashAccounts,
        { id: 'property', name: 'Property' },
        { id: 'mortgage', name: 'Mortgage' },
      ],
      transactions: [
        ...opening,
        tx('property', 'property', '2026-01-01', 30000000),
        tx('debt', 'mortgage', '2026-01-01', -20000000),
      ],
      classifications: [
        ...liquidClasses,
        {
          ...classification,
          accountId: 'property',
          kind: 'asset',
          isLiquid: false,
        },
        {
          ...classification,
          accountId: 'mortgage',
          kind: 'loan',
          isLiquid: false,
        },
      ],
      asOf: '2026-01-01',
      currency,
    });
    expect(sheet.totalAssets).toBe(30100000);
    expect(sheet.totalLiabilities).toBe(20000000);
    expect(sheet.netEquity).toBe(10100000);
    expect(sheet.liquidity).toBe(100000);
    expect(sheet.totalAssets).toBe(sheet.totalLiabilities + sheet.netEquity);
  });
});

describe('CFM obligations and validation', () => {
  it('tracks partial settlement, write-off and reversal without allowing overpayment', () => {
    const paid = settlement('paid', {
      obligationId: 'ticket',
      date: '2026-01-10',
      amount: 4000,
      kind: 'payment',
    });
    const writeoff = settlement('writeoff', {
      obligationId: 'ticket',
      date: '2026-01-20',
      amount: 6000,
      kind: 'writeoff',
      notes: 'Released',
    });
    expect(getObligationStatus(obligation, [paid], '2026-01-15')).toMatchObject(
      { outstanding: 6000, paid: 4000, status: 'partially-settled' },
    );
    expect(
      getObligationStatus(obligation, [paid, writeoff], '2026-01-31'),
    ).toMatchObject({
      outstanding: 0,
      writtenOff: 6000,
      status: 'written-off',
    });
    const reversal = settlement('reverse', {
      obligationId: 'ticket',
      date: '2026-02-02',
      amount: 6000,
      kind: 'reversal',
      reversesId: 'writeoff',
      notes: 'Reopened',
    });
    expect(
      getObligationStatus(obligation, [paid, writeoff, reversal], '2026-02-03'),
    ).toMatchObject({ outstanding: 6000, writtenOff: 0, status: 'overdue' });
    expect(() =>
      getObligationStatus(
        obligation,
        [settlement('over', { ...paid.data, amount: 11000 })],
        '2026-01-31',
      ),
    ).toThrow(/exceeds/);
    expect(() =>
      getObligationStatus(
        obligation,
        [
          paid,
          { ...reversal, data: { ...reversal.data, reversesId: 'missing' } },
        ],
        '2026-02-03',
      ),
    ).toThrow(/missing/);
  });

  it('does not apply future settlement history to earlier statements', () => {
    const future = settlement('future', {
      obligationId: 'ticket',
      date: '2026-03-01',
      amount: 10000,
      kind: 'payment',
    });
    expect(
      getObligationStatus(obligation, [future], '2026-01-01').outstanding,
    ).toBe(10000);
    expect(
      getObligationStatus(obligation, [future], '2026-03-01').outstanding,
    ).toBe(0);
  });

  it('narrows validated CFM data and rejects malformed saved records', () => {
    const record: CfmRecord = {
      id: 'classification',
      kind: 'classification',
      data: classification,
      updatedAt: '2026-01-01T00:00:00Z',
    };
    expect(getCfmRecords([record], 'classification')[0]?.data.kind).toBe(
      'cash',
    );
    expect(() =>
      validateCfmRecord({
        ...record,
        data: { ...classification, kind: 'credit-card', isLiquid: true },
      }),
    ).toThrow(/liquidity/);
    expect(() =>
      validateCfmRecord({
        ...record,
        data: { ...classification, currency: 'usd' },
      }),
    ).toThrow(/Currency/);
    expect(() =>
      validateCfmRecord({
        ...record,
        data: { ...classification, paymentDay: 32 },
      }),
    ).toThrow(/days/);
    expect(() =>
      validateCfmRecord({ ...record, updatedAt: 'not a date' }),
    ).toThrow(/envelope/);
  });
});

describe('CFM liquidity projection', () => {
  it('nets transfers between included accounts and deducts transfers out of eligible cash', () => {
    const internal: CfmForecastEvent = {
      id: 'transfer',
      accountId: 'checking',
      transferAccountId: 'savings',
      date: '2026-01-02',
      amount: -50000,
      currency,
      source: 'manual',
    };
    expect(forecast([internal]).closingLiquidity).toBe(100000);
    const result = projectLiquidity({
      accounts: cashAccounts,
      classifications: [
        classification,
        { ...classification, accountId: 'savings', isLiquid: false },
      ],
      transactions: opening,
      events: [internal],
      currency,
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    expect(result.closingLiquidity).toBe(50000);
    expect(result.excludedAccounts).toContain('savings');
  });

  it('deduplicates a posted future schedule and preserves the balance identity each day', () => {
    const schedule: CfmForecastEvent = {
      id: 'schedule',
      accountId: 'checking',
      date: '2026-01-10',
      amount: -10000,
      currency,
      source: 'schedule',
      scheduleId: 'rent',
    };
    const result = projectLiquidity({
      accounts: cashAccounts,
      classifications: liquidClasses,
      transactions: [
        ...opening,
        tx('posted', 'checking', '2026-01-10', -10000, { schedule: 'rent' }),
      ],
      events: [schedule],
      currency,
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    expect(result.closingLiquidity).toBe(90000);
    for (const point of result.daily) {
      expect(point.closing).toBe(
        point.opening + point.inflows - point.outflows,
      );
    }
    expect(result.monthly[0]?.closing).toBe(result.closingLiquidity);
  });

  it('excludes uncertain receivables, reports undated liabilities and can delay collections', () => {
    const ar: CfmRecord<CfmObligation> = {
      id: 'ticket',
      kind: 'obligation',
      data: obligation,
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const ap: CfmRecord<CfmObligation> = {
      ...ar,
      id: 'undated',
      data: { ...obligation, direction: 'payable', dueDate: undefined },
    };
    const common = {
      accounts: [...cashAccounts, { id: 'ar', name: 'Receivables' }],
      classifications: liquidClasses,
      transactions: opening,
      obligations: [ar, ap],
      currency,
      startDate: '2026-01-01',
      endDate: '2026-02-28',
    };
    expect(projectLiquidity(common).closingLiquidity).toBe(100000);
    const result = projectLiquidity({
      ...common,
      includeReceivables: true,
      receivableDelayDays: 10,
    });
    expect(result.closingLiquidity).toBe(110000);
    expect(
      result.daily.find(point => point.date === '2026-02-11')?.inflows,
    ).toBe(10000);
    expect(result.undatedObligations).toEqual(['undated']);
  });

  it('uses annual plan residuals once after posted spending and scheduled commitments', () => {
    const plan = { ...annual, amount: 120000 };
    const result = projectLiquidity({
      accounts: cashAccounts,
      classifications: liquidClasses,
      transactions: [
        ...opening,
        tx('food', 'checking', '2026-01-01', -3000, { category: 'food' }),
      ],
      events: [
        {
          id: 'food2',
          accountId: 'checking',
          date: '2026-01-10',
          amount: -2000,
          categoryId: 'food',
          source: 'schedule',
          currency,
        },
      ],
      annualPlans: [plan],
      currency,
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    });
    expect(result.openingLiquidity).toBe(97000);
    expect(result.closingLiquidity).toBe(90000);
    expect(result.daily.at(-1)?.outflows).toBe(5000);
  });

  it('moves card purchases to the payment date rather than charging cash on purchase', () => {
    const card: CfmAccountClassification = {
      ...classification,
      accountId: 'card',
      kind: 'credit-card',
      isLiquid: false,
      paymentAccountId: 'checking',
      statementDay: 15,
      paymentDay: 10,
    };
    const result = projectLiquidity({
      accounts: [...cashAccounts, { id: 'card', name: 'Card' }],
      classifications: [...liquidClasses, card],
      transactions: [...opening, tx('debt', 'card', '2026-01-01', -10000)],
      events: [
        {
          id: 'charge',
          accountId: 'card',
          date: '2026-01-20',
          amount: -5000,
          currency,
          source: 'schedule',
        },
      ],
      currency,
      startDate: '2026-01-01',
      endDate: '2026-03-31',
    });
    expect(result.currentLiabilities).toBe(10000);
    expect(
      result.daily.find(point => point.date === '2026-01-10')?.outflows,
    ).toBe(10000);
    expect(
      result.daily.find(point => point.date === '2026-01-20')?.outflows,
    ).toBe(0);
    expect(
      result.daily.find(point => point.date === '2026-03-10')?.outflows,
    ).toBe(5000);
    expect(result.closingLiquidity).toBe(85000);
  });

  it('has no infinite ratio at zero liabilities and does not project non-cash valuations', () => {
    const result = forecast([
      {
        id: 'value',
        accountId: 'checking',
        date: '2026-01-10',
        amount: 90000,
        currency,
        source: 'manual',
        nonCash: true,
      },
    ]);
    expect(result.coverageRatio).toBeNull();
    expect(result.closingLiquidity).toBe(100000);
    expect(() =>
      forecast([
        {
          id: 'fx',
          accountId: 'checking',
          date: '2026-01-10',
          amount: 10000,
          currency: 'EUR',
          source: 'manual',
        },
      ]),
    ).toThrow(/currencies/);
  });
});

describe('property valuation sources', () => {
  const asset: CfmAsset = {
    ...car,
    policy: { method: 'source-average', effectiveDate: '2026-01-01' },
    valuationSources: [
      {
        id: 'tax',
        name: 'Tax assessment',
        startDate: '2026-01-01',
        readings: [
          {
            id: 'tax-jan',
            name: 'Tax assessment',
            date: '2026-01-01',
            value: 30000000,
            recordedAt: '2026-01-01T12:00:00Z',
            url: 'https://tax.example/property',
          },
          {
            id: 'tax-june',
            name: 'Tax assessment',
            date: '2026-06-01',
            value: 33000000,
            recordedAt: '2026-06-01T12:00:00Z',
          },
        ],
      },
      {
        id: 'zillow',
        name: 'Zillow estimate',
        startDate: '2026-01-01',
        readings: [
          {
            id: 'zillow-jan',
            name: 'Zillow estimate',
            date: '2026-01-01',
            value: 36000000,
            recordedAt: '2026-01-01T12:00:00Z',
          },
        ],
      },
      { id: 'blank', name: 'Appraisal', startDate: '2026-01-01', readings: [] },
    ],
  };
  it('equally weights the latest estimate per source without changing past averages', () => {
    expect(getAssetSourceAverage(asset, '2026-05-31').value).toBe(33000000);
    const june = getAssetSourceAverage(asset, '2026-06-01');
    expect(june.value).toBe(34500000);
    expect(june.inputs.map(item => item.id)).toEqual([
      'tax-june',
      'zillow-jan',
    ]);
    expect(getAssetSourceAverage(asset, '2025-12-31')).toEqual({
      value: null,
      inputs: [],
    });
  });
  it('uses effective retirement dates and includes genuine zero-valued estimates', () => {
    const next = structuredClone(asset);
    next.valuationSources![1].retiredDate = '2026-07-01';
    expect(getAssetSourceAverage(next, '2026-06-30').value).toBe(34500000);
    expect(getAssetSourceAverage(next, '2026-07-01').value).toBe(33000000);
    next.valuationSources![0].readings.push({
      id: 'zero',
      name: 'Tax assessment',
      date: '2026-08-01',
      value: 0,
      recordedAt: '2026-08-01T12:00:00Z',
    });
    expect(getAssetSourceAverage(next, '2026-08-01').value).toBe(0);
    next.valuationSources![0].retiredDate = '2026-09-01';
    expect(getAssetSourceAverage(next, '2026-09-01').value).toBeNull();
  });
  it('rounds half a minor unit up and avoids overflowing large valid estimates', () => {
    const small = structuredClone(asset);
    small.valuationSources![0].readings = [
      {
        id: 'a',
        name: 'A',
        date: '2026-01-01',
        recordedAt: '2026-01-01T12:00:00Z',
        value: 1,
      },
    ];
    small.valuationSources![1].readings[0].value = 2;
    expect(getAssetSourceAverage(small, '2026-01-01').value).toBe(2);
    small.valuationSources![0].readings[0].value = Number.MAX_SAFE_INTEGER;
    small.valuationSources![1].readings[0].value = Number.MAX_SAFE_INTEGER;
    expect(getAssetSourceAverage(small, '2026-01-01').value).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });
  it.each([
    // eslint-disable-next-line no-script-url -- Valuation links must reject executable URLs.
    'javascript:alert(1)',
    'data:text/html,test',
    'file:///tmp/test',
    'https://user:password@example.com',
    '/relative',
  ])('rejects unsafe or incomplete source link %s', url => {
    expect(() => normalizeCfmValuationUrl(url)).toThrow();
  });
  it('normalizes user-provided HTTP and HTTPS links without fetching them', () => {
    expect(normalizeCfmValuationUrl(' https://tax.example/property?q=1 ')).toBe(
      'https://tax.example/property?q=1',
    );
    expect(normalizeCfmValuationUrl('')).toBeUndefined();
    expect(normalizeCfmValuationUrl('http://appraisal.example')).toBe(
      'http://appraisal.example/',
    );
  });
  it('rejects invalid source histories rather than silently dropping them', () => {
    const invalid = structuredClone(asset);
    invalid.valuationSources![0].readings[0].value = -1;
    expect(() => getAssetSourceAverage(invalid, '2026-01-01')).toThrow(
      'negative',
    );
    invalid.valuationSources![0].readings[0].value = 1.5;
    expect(() => getAssetSourceAverage(invalid, '2026-01-01')).toThrow(
      'integer',
    );
  });
});

it('annual chart uses cumulative expectations, refunds and split children, and omits future actuals', () => {
  const points = getAnnualPlanSeries(
    [annual],
    [
      {
        id: 'spend',
        account: 'cash',
        category: 'food',
        date: '2026-01-04',
        amount: -10000,
      },
      {
        id: 'refund',
        account: 'cash',
        category: 'food',
        date: '2026-02-01',
        amount: 2500,
      },
      {
        id: 'parent',
        account: 'cash',
        category: 'food',
        date: '2026-02-02',
        amount: -2000,
        is_parent: true,
      },
      {
        id: 'child',
        account: 'cash',
        category: 'food',
        date: '2026-02-02',
        amount: -2000,
        is_child: true,
      },
    ],
    2026,
    '2026-02-15',
  );
  expect(points[0]).toMatchObject({ expected: 10000, actual: 10000 });
  expect(points[1]).toMatchObject({ expected: 20000, actual: 9500 });
  expect(points[2]?.actual).toBeNull();
  expect(points[11]?.expected).toBe(120000);
  expect(
    getAnnualPlanSeries([annual], [], 2026, '2027-01-01', 'other')[11],
  ).toMatchObject({ expected: 0, actual: 0 });
});

it('totals annual plans before rounding the average month to minor units', () => {
  expect(getAnnualPlanTotals([])).toEqual({ annual: 0, averageMonthly: 0 });
  expect(
    getAnnualPlanTotals([
      annual,
      { ...annual, categoryId: 'insurance', amount: 120007 },
    ]),
  ).toEqual({ annual: 240007, averageMonthly: 20001 });
});

it('substitutes modeled asset values once in account, group and overall totals', () => {
  const values = [
    {
      accountId: 'car',
      groupId: 'vehicles',
      value: 60000,
      ledgerBalance: 120000,
    },
    {
      accountId: 'equipment',
      groupId: 'office',
      value: 10000,
      ledgerBalance: 20000,
    },
  ];
  expect(getAssetDisplayBalance(values, 120000, { accountId: 'car' })).toBe(
    60000,
  );
  expect(getAssetDisplayBalance(values, 160000, { groupId: 'vehicles' })).toBe(
    100000,
  );
  expect(getAssetDisplayBalance(values, 200000)).toBe(130000);
  expect(getAssetDisplayBalance(values, 50000, { offbudget: false })).toBe(
    50000,
  );
  expect(getAssetDisplayBalance(values, 50000, { accountId: 'cash' })).toBe(
    50000,
  );
  expect(getAssetDisplayBalance(values, null)).toBeNull();
  expect(
    getAssetDisplayBalance([{ ...values[0], ledgerBalance: 60000 }], 200000),
  ).toBe(200000);
});

it('values modeled assets once on a dated balance sheet and preserves historical cost', () => {
  const accounts = [{ id: 'car', name: 'Car', offbudget: true, closed: false }];
  const transactions = [
    { id: 'opening-car', account: 'car', date: '2026-01-01', amount: 120000 },
  ];
  const input = {
    accounts,
    transactions,
    classifications: [
      {
        ...classification,
        accountId: 'car',
        kind: 'asset' as const,
        isLiquid: false,
      },
    ],
    currency,
    assets: [car],
  };
  expect(buildBalanceSheet({ ...input, asOf: '2026-01-01' }).netEquity).toBe(
    120000,
  );
  expect(buildBalanceSheet({ ...input, asOf: '2026-07-01' }).netEquity).toBe(
    60000,
  );
  expect(transactions[0].amount).toBe(120000);
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as sqlite from '#platform/server/sqlite';
import * as db from '#server/db';
import * as prefs from '#server/prefs';
import { createSchedule } from '#server/schedules/app';
import { batchUpdateTransactions } from '#server/transactions';
import { clearUndo, undo, withUndo } from '#server/undo';
import { safeUnzip } from '#server/util/zip';
import {
  getAccountBalances,
  getAssetSourceAverage,
  getCfmRecords,
  getObligationStatus,
  isCfmCategoryVisible,
  valueAsset,
} from '#shared/cfm';
import type { CfmRecord } from '#types/models/cfm';

import {
  createAccount,
  createAsset,
  ensureObligationAccount,
  getAssetAccountValues,
  getState,
  postAdjustment,
  saveAnnualPlan,
  saveClassifications,
  saveRecord,
  settleObligation,
  updateAssetSource,
  valueAssetAccount,
} from './app';
import { convertCfmDatabase, exportForActualBudget } from './portability';
import {
  projectCfmLiquidity,
  runReport,
  scheduleForecastEvents,
} from './views';

let temporaryDirectory: string;
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-31T12:00:00Z'));
  temporaryDirectory = await mkdtemp(join(tmpdir(), 'actual-cfm-test-'));
  vi.stubEnv('ACTUAL_DATA_DIR', temporaryDirectory);
  await global.emptyDatabase()();
  await prefs.loadPrefs();
  clearUndo();
  await db.insertCategoryGroup({
    id: 'expenses',
    name: 'Expenses',
    is_income: 0,
  });
  await db.insertCategory({
    id: 'tickets',
    name: 'Entertainment',
    cat_group: 'expenses',
    is_income: 0,
  });
});
afterEach(async () => {
  db.closeDatabase();
  prefs.unloadPrefs();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(temporaryDirectory, { recursive: true, force: true });
});

async function account(id: string, offbudget = true) {
  await db.insertAccount({
    id,
    name: id,
    offbudget: offbudget ? 1 : 0,
    closed: 0,
  });
  await db.insertPayee({ id: `payee-${id}`, name: '', transfer_acct: id });
}
const envelope = (
  id: string,
  kind: CfmRecord['kind'],
  data: Record<string, unknown>,
): CfmRecord => ({ id, kind, data, updatedAt: new Date().toISOString() });

test('dated balance targets include uncleared entries, preserve later entries, retry safely, and undo atomically', async () => {
  await account('property');
  await db.insertTransaction({
    id: 'opening',
    account: 'property',
    date: '2026-01-01',
    amount: 20000,
    cleared: false,
  });
  await db.insertTransaction({
    id: 'later',
    account: 'property',
    date: '2026-03-01',
    amount: -1000,
    cleared: true,
  });
  const input = {
    accountId: 'property',
    targetBalance: -5000,
    date: '2026-02-01',
    reason: 'Correction',
    requestId: 'balance-1',
  };
  const result = await withUndo(() => postAdjustment(input));
  expect(result.adjustment).toBe(-25000);
  expect(await postAdjustment(input)).toEqual(result);
  expect(
    getAccountBalances((await getState()).transactions, '2026-03-01').property,
  ).toBe(-6000);
  await undo();
  expect(
    getAccountBalances((await getState()).transactions, '2026-03-01').property,
  ).toBe(19000);
  expect((await getState()).records).toHaveLength(0);
  const zero = await postAdjustment({
    ...input,
    targetBalance: 20000,
    requestId: 'zero',
  });
  expect(zero.transactionId).toBeNull();
  await account('checking', false);
  await expect(
    postAdjustment({ ...input, accountId: 'checking' }),
  ).rejects.toThrow('off-budget');
  await db.updateAccount({ id: 'property', account_sync_source: 'simpleFin' });
  await expect(
    postAdjustment({ ...input, requestId: 'linked' }),
  ).rejects.toThrow('manual');
});

test('ticket purchase and imported partial repayments allocate cash exactly once', async () => {
  await account('card', false);
  await account('checking', false);
  await account('receivables');
  await db.insertTransaction({
    id: 'purchase',
    account: 'card',
    amount: -40000,
    date: '2026-01-10',
    category: 'tickets',
  });
  for (const friend of ['Alice', 'Bob', 'Carol']) {
    await saveRecord({
      record: envelope(friend, 'obligation', {
        accountId: 'receivables',
        direction: 'receivable',
        counterparty: friend,
        amount: 10000,
        currency: 'USD',
        date: '2026-01-10',
        sourceTransactionId: 'purchase',
        categoryId: 'tickets',
      }),
    });
  }
  let state = await getState();
  expect(getAccountBalances(state.transactions, '2026-02-01')).toMatchObject({
    card: -40000,
    receivables: 30000,
  });
  expect(
    state.transactions
      .filter(row => row.category === 'tickets' && !row.is_parent)
      .reduce((sum, row) => sum + row.amount, 0),
  ).toBe(-10000);
  await db.insertTransaction({
    id: 'deposit',
    account: 'checking',
    amount: 15000,
    date: '2026-01-20',
  });
  await settleObligation({
    obligationId: 'Alice',
    amount: 10000,
    date: '2026-01-20',
    accountId: 'checking',
    transactionId: 'deposit',
    kind: 'payment',
    requestId: 'alice-paid',
  });
  await settleObligation({
    obligationId: 'Bob',
    amount: 5000,
    date: '2026-01-20',
    accountId: 'checking',
    transactionId: 'deposit',
    kind: 'payment',
    requestId: 'bob-part-paid',
  });
  state = await getState();
  expect(getAccountBalances(state.transactions, '2026-02-01')).toMatchObject({
    card: -40000,
    receivables: 15000,
    checking: 15000,
  });
  const bob = getCfmRecords(state.records, 'obligation').find(
    row => row.id === 'Bob',
  )!;
  expect(
    getObligationStatus(
      bob.data,
      getCfmRecords(state.records, 'settlement'),
      '2026-02-01',
      bob.id,
    ).outstanding,
  ).toBe(5000);
  await expect(
    settleObligation({
      obligationId: 'Bob',
      amount: 6000,
      date: '2026-01-21',
      accountId: 'checking',
      kind: 'payment',
      requestId: 'overpaid',
    }),
  ).rejects.toThrow('exceeds');
});

test('realized valuations create dated non-cash ledger history and export without CFM metadata', async () => {
  const { accountId } = await createAccount({
    name: 'Property',
    kind: 'asset',
    initialBalance: 100000,
    date: '2026-01-01',
    currency: 'USD',
    requestId: 'property',
  });
  await saveRecord({
    record: envelope('asset', 'asset', {
      accountId,
      name: 'Property',
      currency: 'USD',
      acquisitionDate: '2026-01-01',
      acquisitionValue: 100000,
      policy: { method: 'manual', effectiveDate: '2026-01-01' },
    }),
  });
  await valueAssetAccount({
    assetId: 'asset',
    date: '2026-06-01',
    value: 120000,
    reason: 'Appraisal',
    requestId: 'appraisal',
  });
  await valueAssetAccount({
    assetId: 'asset',
    date: '2026-06-01',
    value: 120000,
    reason: 'Appraisal',
    requestId: 'appraisal',
  });
  const before = await getState();
  expect(getAccountBalances(before.transactions, '2026-05-31')[accountId]).toBe(
    100000,
  );
  expect(getAccountBalances(before.transactions, '2026-06-01')[accountId]).toBe(
    120000,
  );
  const exported = await exportForActualBudget();
  const upstream = safeUnzip(exported.data);
  const target = await sqlite.openDatabase(Buffer.from(upstream['db.sqlite']!));
  try {
    expect(
      sqlite.runQuery(
        target,
        "SELECT * FROM notes WHERE id LIKE 'cfm:v1:%'",
        [],
        true,
      ),
    ).toHaveLength(0);
    expect(
      sqlite.runQuery(
        target,
        'SELECT * FROM transactions WHERE tombstone=0',
        [],
        true,
      ),
    ).toHaveLength(2);
    expect(exported.receipt.accounts[0]?.checkpoints).toEqual([
      { date: '20260101', balance: 100000 },
      { date: '20260601', balance: 120000 },
    ]);
    const archive = safeUnzip(exported.archive);
    expect(archive['full-cfm-backup.zip']).toBeDefined();
    expect(
      new TextDecoder().decode(archive['cfm-records-and-audit.json']),
    ).toContain('Appraisal');
    const restored = await sqlite.openDatabase(
      Buffer.from(safeUnzip(archive['full-cfm-backup.zip']!)['db.sqlite']!),
    );
    try {
      expect((await convertCfmDatabase(restored)).checkpoints).toEqual(
        exported.receipt.accounts,
      );
    } finally {
      sqlite.closeDatabase(restored);
    }
  } finally {
    sqlite.closeDatabase(target);
  }
  await expect(
    exportForActualBudget({ targetVersion: 'unsupported' }),
  ).rejects.toThrow('pinned');
});

test('write-offs, allocation reversals, and payable recognition change expenses without moving cash', async () => {
  await account('checking', false);
  await account('ar');
  await account('ap');
  await db.insertTransaction({
    id: 'opening-ar',
    account: 'ar',
    date: '2026-01-01',
    amount: 10000,
  });
  await saveRecord({
    record: envelope('old-claim', 'obligation', {
      accountId: 'ar',
      direction: 'receivable',
      counterparty: 'Alice',
      amount: 10000,
      currency: 'USD',
      date: '2026-01-01',
      existingBalance: true,
      categoryId: 'tickets',
    }),
  });
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01').ar,
  ).toBe(10000);
  await settleObligation({
    obligationId: 'old-claim',
    amount: 4000,
    date: '2026-01-10',
    accountId: 'checking',
    kind: 'writeoff',
    notes: 'Uncollectible',
    requestId: 'loss',
  });
  let state = await getState();
  expect(getAccountBalances(state.transactions, '2026-02-01')).toMatchObject({
    checking: 0,
    ar: 6000,
  });
  expect(
    state.transactions
      .filter(row => row.category === 'tickets' && !row.is_parent)
      .reduce((sum, row) => sum + row.amount, 0),
  ).toBe(-4000);
  await settleObligation({
    obligationId: 'old-claim',
    amount: 4000,
    date: '2026-01-11',
    accountId: 'checking',
    kind: 'reversal',
    reversesId: 'settlement:loss',
    notes: 'Recovery now expected',
    requestId: 'restore',
  });
  await saveRecord({
    record: envelope('invoice', 'obligation', {
      accountId: 'ap',
      direction: 'payable',
      counterparty: 'Vendor',
      amount: 5000,
      currency: 'USD',
      date: '2026-01-12',
      counterAccountId: 'checking',
      categoryId: 'tickets',
    }),
  });
  state = await getState();
  expect(getAccountBalances(state.transactions, '2026-02-01')).toMatchObject({
    checking: 0,
    ar: 10000,
    ap: -5000,
  });
  expect(
    state.transactions
      .filter(row => row.category === 'tickets' && !row.is_parent)
      .reduce((sum, row) => sum + row.amount, 0),
  ).toBe(-5000);
  await expect(
    batchUpdateTransactions({
      updated: [{ id: 'cfm-recognition-invoice', amount: 1 }],
    }),
  ).rejects.toThrow('managed');
  // An unchanged bank-import refresh must not be mistaken for a financial edit.
  await batchUpdateTransactions({
    updated: [
      { id: 'cfm-recognition-invoice', amount: -5000, date: '2026-01-12' },
    ],
  });
  await batchUpdateTransactions({
    updated: [{ id: 'cfm-recognition-invoice', notes: 'Additional note' }],
  });
});

test('scheduled realization does not compound a simple-rate policy or rewrite historical policies', async () => {
  await account('investment');
  await db.insertTransaction({
    id: 'opening-investment',
    account: 'investment',
    date: '2026-01-01',
    amount: 120000,
  });
  const asset = await saveRecord({
    record: envelope('holding', 'asset', {
      accountId: 'investment',
      name: 'Holding',
      currency: 'USD',
      acquisitionDate: '2026-01-01',
      acquisitionValue: 120000,
      policy: {
        method: 'fixed-rate',
        effectiveDate: '2026-01-01',
        baseValue: 120000,
        annualRateBasisPoints: 1200,
        compound: false,
        postingFrequency: 'monthly',
      },
    }),
  });
  await valueAssetAccount({
    assetId: asset.id,
    date: '2026-02-01',
    value: 0,
    modeled: true,
    requestId: 'feb',
  });
  await valueAssetAccount({
    assetId: asset.id,
    date: '2026-03-01',
    value: 0,
    modeled: true,
    requestId: 'mar',
  });
  expect(
    getAccountBalances((await getState()).transactions, '2026-03-01')
      .investment,
  ).toBe(122400);
  const current = (await getState()).records.find(row => row.id === asset.id)!;
  const corrected = await saveRecord({
    record: {
      ...current,
      data: {
        ...current.data,
        policy: { method: 'manual', effectiveDate: '2026-01-01' },
      },
    },
  });
  expect(corrected.data.policyHistory).toEqual([]);
  expect(
    (await getState()).records.some(
      row =>
        row.kind === 'audit' &&
        row.data.recordId === asset.id &&
        row.data.before,
    ),
  ).toBe(true);
});

test('every report section materializes and an archive survives subsequent ledger and template edits', async () => {
  await account('checking', false);
  await db.insertTransaction({
    id: 'income',
    account: 'checking',
    date: '2026-01-01',
    amount: 100000,
  });
  await account('asset');
  await saveRecord({
    record: envelope('report-asset', 'asset', {
      accountId: 'asset',
      name: 'Car',
      currency: 'USD',
      acquisitionDate: '2026-01-01',
      acquisitionValue: 120000,
      policy: {
        method: 'straight-line',
        effectiveDate: '2026-01-01',
        usefulLifeMonths: 60,
      },
    }),
  });
  const sections = [
    'balance-sheet',
    'annual-plan',
    'assets',
    'obligations',
    'liquidity',
    'table',
    'chart',
  ].map(type => ({
    id: type,
    type,
    title: type,
    ...(type === 'table' || type === 'chart'
      ? {
          source: 'accounts',
          valueKeys: ['amount'],
          xKey: 'name',
          chartType: 'bar',
        }
      : {}),
  }));
  const template = await saveRecord({
    record: envelope('report-template', 'report-template', {
      name: 'Annual statement',
      period: 'annual',
      revision: 1,
      sections,
    }),
  });
  const run = await runReport({
    templateId: template.id,
    asOf: '2026-10-31',
    requestId: 'report-2026',
  });
  const original = JSON.stringify(run.data);
  expect(
    Array.isArray(run.data.sections) &&
      run.data.sections.find(section => section.id === 'assets')?.rows[0],
  ).toMatchObject({
    opening: 0,
    additions: 120000,
    disposals: 0,
    change: -18000,
    value: 102000,
  });
  expect(Array.isArray(run.data.sections) && run.data.sections.length).toBe(7);
  await db.insertTransaction({
    id: 'correction',
    account: 'checking',
    date: '2026-01-01',
    amount: 1000,
  });
  await saveRecord({
    record: {
      ...template,
      data: { ...template.data, name: 'Revised template', revision: 2 },
    },
  });
  expect(
    JSON.stringify(
      (await getState()).records.find(row => row.id === run.id)?.data,
    ),
  ).toBe(original);
  expect((await exportForActualBudget()).archive.length).toBeGreaterThan(0);
});

test('native transfer schedules replace automatic card payments without counting cash twice', async () => {
  await account('checking', false);
  await account('card', false);
  await db.insertTransaction({
    id: 'cash-opening',
    account: 'checking',
    date: '2026-01-01',
    amount: 100000,
  });
  await db.insertTransaction({
    id: 'card-opening',
    account: 'card',
    date: '2026-01-01',
    amount: -10000,
  });
  await saveRecord({
    record: envelope('checking-class', 'classification', {
      accountId: 'checking',
      kind: 'cash',
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: true,
    }),
  });
  await saveRecord({
    record: envelope('card-class', 'classification', {
      accountId: 'card',
      kind: 'credit-card',
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: false,
      paymentAccountId: 'checking',
      statementDay: 15,
      paymentDay: 10,
    }),
  });
  await createSchedule({
    schedule: { name: 'Card payment' },
    conditions: [
      { field: 'date', op: 'is', value: '2026-11-10' },
      { field: 'account', op: 'is', value: 'checking' },
      { field: 'payee', op: 'is', value: 'payee-card' },
      { field: 'amount', op: 'is', value: -5000 },
    ],
  });
  const events = await scheduleForecastEvents(
    '2026-11-01',
    '2026-11-30',
    'USD',
  );
  expect(events[0]?.transferAccountId).toBe('card');
  expect(
    (
      await projectCfmLiquidity({
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      })
    ).closingLiquidity,
  ).toBe(90000);
});

test('unsupported financial tables refuse conversion while leaving the source ledger intact', async () => {
  await account('checking');
  await db.insertTransaction({
    id: 'retained',
    account: 'checking',
    date: '2026-01-01',
    amount: 12345,
  });
  db.execQuery(
    'CREATE TABLE unsupported_financial_data (id TEXT PRIMARY KEY, amount INTEGER)',
  );
  db.runQuery('INSERT INTO unsupported_financial_data VALUES (?,?)', [
    'retained',
    6789,
  ]);
  await expect(exportForActualBudget()).rejects.toThrow(
    'Unsupported financial table',
  );
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01').checking,
  ).toBe(12345);
  expect(
    (
      await db.first<{ amount: number }>(
        'SELECT amount FROM unsupported_financial_data',
      )
    )?.amount,
  ).toBe(6789);
});

test('allocating an imported transaction with an apostrophe in its identifier preserves the split', async () => {
  await account('card', false);
  await account('ar');
  await db.insertTransaction({
    id: "merchant's-id",
    account: 'card',
    amount: -20000,
    date: '2026-01-01',
    category: 'tickets',
  });
  await saveRecord({
    record: envelope('safe-obligation', 'obligation', {
      accountId: 'ar',
      direction: 'receivable',
      counterparty: 'Friend',
      amount: 10000,
      currency: 'USD',
      date: '2026-01-01',
      sourceTransactionId: "merchant's-id",
    }),
  });
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01'),
  ).toMatchObject({ card: -20000, ar: 10000 });
});

async function propertyWithSources() {
  const { accountId } = await createAccount({
    name: 'Home',
    kind: 'asset',
    initialBalance: 30000000,
    date: '2026-01-01',
    currency: 'USD',
    requestId: 'home-account',
  });
  const asset = await saveRecord({
    record: envelope('home', 'asset', {
      accountId,
      name: 'Home',
      currency: 'USD',
      acquisitionDate: '2026-01-01',
      acquisitionValue: 30000000,
      policy: { method: 'source-average', effectiveDate: '2026-01-01' },
    }),
  });
  return { accountId, asset };
}
async function sourceUpdate(
  sourceId: string,
  value: number | undefined,
  date = '2026-01-01',
  extra = {},
) {
  const current = (await getState()).records.find(item => item.id === 'home')!;
  return {
    assetId: 'home',
    sourceId,
    name: sourceId,
    url: `https://${sourceId}.example/home`,
    date,
    ...(value === undefined ? {} : { value }),
    requestId: `${sourceId}-${date}`,
    expectedUpdatedAt: current.updatedAt,
    ...extra,
  };
}

test('manual property sources post exact averages, retain history, retry safely and undo atomically', async () => {
  const { accountId } = await propertyWithSources();
  await updateAssetSource(await sourceUpdate('tax', 30000000));
  const zillow = await sourceUpdate('zillow', 36000000);
  await withUndo(() => updateAssetSource(zillow));
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01')[
      accountId
    ],
  ).toBe(33000000);
  const count = (await getState()).transactions.length;
  await updateAssetSource(zillow);
  expect((await getState()).transactions).toHaveLength(count);
  await undo();
  let home = getCfmRecords((await getState()).records, 'asset')[0]!;
  expect(home.data.valuationSources).toHaveLength(1);
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01')[
      accountId
    ],
  ).toBe(30000000);
  await updateAssetSource(
    await sourceUpdate('zillow', 36000000, '2026-01-01', {
      requestId: 'zillow-again',
    }),
  );
  await updateAssetSource(await sourceUpdate('redfin', 33000000));
  await updateAssetSource(await sourceUpdate('tax', 33000000, '2026-06-01'));
  home = getCfmRecords((await getState()).records, 'asset')[0]!;
  expect(
    home.data.valuationSources?.find(source => source.id === 'tax')?.readings,
  ).toHaveLength(2);
  expect(getAssetSourceAverage(home.data, '2026-01-01').value).toBe(33000000);
  expect(valueAsset(home.data, '2026-01-01').value).toBe(33000000);
  expect(valueAsset(home.data, '2026-06-01')).toMatchObject({
    value: 34000000,
    method: 'source-average',
    sourceInputs: expect.arrayContaining([
      expect.objectContaining({ name: 'tax', value: 33000000 }),
    ]),
  });
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01')[
      accountId
    ],
  ).toBe(33000000);
  expect(
    getAccountBalances((await getState()).transactions, '2026-06-01')[
      accountId
    ],
  ).toBe(34000000);
  await expect(
    updateAssetSource(await sourceUpdate('tax', 31000000, '2026-02-01')),
  ).rejects.toThrow('later balance history');
  await expect(
    updateAssetSource({ ...zillow, requestId: 'stale' }),
  ).rejects.toThrow('changed');
  await expect(
    saveRecord({
      record: { ...home, data: { ...home.data, valuationSources: [] } },
    }),
  ).rejects.toThrow('valuation source operation');
  await expect(
    valueAssetAccount({
      assetId: 'home',
      date: '2026-06-01',
      value: 1,
      requestId: 'override',
    }),
  ).rejects.toThrow('valuation sources');
});

test('source links and retirement preserve their dated inputs without invented zero balances', async () => {
  const { accountId } = await propertyWithSources();
  await updateAssetSource(await sourceUpdate('tax', 30000000));
  await updateAssetSource(await sourceUpdate('zillow', 36000000));
  const before = (await getState()).transactions.length;
  await updateAssetSource(
    await sourceUpdate('tax', undefined, '2026-02-01', {
      name: 'County assessor',
      url: 'https://county.example/new',
      requestId: 'change-url',
    }),
  );
  expect((await getState()).transactions).toHaveLength(before);
  let home = getCfmRecords((await getState()).records, 'asset')[0]!;
  expect(
    home.data.valuationSources?.find(source => source.id === 'tax')
      ?.readings[0],
  ).toMatchObject({ name: 'tax', url: 'https://tax.example/home' });
  await updateAssetSource(
    await sourceUpdate('tax', undefined, '2026-03-01', {
      retire: true,
      requestId: 'retire-tax',
    }),
  );
  home = getCfmRecords((await getState()).records, 'asset')[0]!;
  expect(getAssetSourceAverage(home.data, '2026-02-28').value).toBe(33000000);
  expect(getAssetSourceAverage(home.data, '2026-03-01').value).toBe(36000000);
  await updateAssetSource(
    await sourceUpdate('zillow', undefined, '2026-04-01', {
      retire: true,
      requestId: 'retire-last',
    }),
  );
  home = getCfmRecords((await getState()).records, 'asset')[0]!;
  expect(getAssetSourceAverage(home.data, '2026-04-01').value).toBeNull();
  expect(
    getAccountBalances((await getState()).transactions, '2026-04-01')[
      accountId
    ],
  ).toBe(36000000);
  expect(
    home.data.valuationSources?.flatMap(source => source.readings),
  ).toHaveLength(2);
});

test('source averages and dated balance logs survive compatible export, archive, and native recovery', async () => {
  const { accountId } = await propertyWithSources();
  await updateAssetSource(await sourceUpdate('tax', 30000000));
  await updateAssetSource(await sourceUpdate('zillow', 36000000, '2026-06-01'));
  const exported = await exportForActualBudget();
  expect(
    exported.receipt.accounts.find(item => item.accountId === accountId)
      ?.checkpoints,
  ).toEqual([
    { date: '20260101', balance: 30000000 },
    { date: '20260601', balance: 33000000 },
  ]);
  const archive = safeUnzip(exported.archive);
  const audit = new TextDecoder().decode(archive['cfm-records-and-audit.json']);
  expect(audit).toContain('https://tax.example/home');
  expect(audit).toContain('source-average');
  expect(new TextDecoder().decode(archive['cfm-records.csv'])).toContain(
    'valuationSources',
  );
  const restored = await sqlite.openDatabase(
    Buffer.from(safeUnzip(archive['full-cfm-backup.zip']!)['db.sqlite']!),
  );
  try {
    expect((await convertCfmDatabase(restored)).checkpoints).toEqual(
      exported.receipt.accounts,
    );
  } finally {
    sqlite.closeDatabase(restored);
  }
  const upstream = await sqlite.openDatabase(
    Buffer.from(safeUnzip(exported.data)['db.sqlite']!),
  );
  try {
    expect(
      sqlite.runQuery(
        upstream,
        "SELECT * FROM notes WHERE id LIKE 'cfm:v1:%'",
        [],
        true,
      ),
    ).toHaveLength(0);
    expect(
      sqlite.runQuery(
        upstream,
        'SELECT * FROM transactions WHERE tombstone=0',
        [],
        true,
      ).length,
    ).toBeGreaterThan(1);
  } finally {
    sqlite.closeDatabase(upstream);
  }
});

test('asset reports archive the source estimates and original links behind their average', async () => {
  await propertyWithSources();
  await updateAssetSource(await sourceUpdate('tax', 30000000));
  await updateAssetSource(await sourceUpdate('zillow', 36000000));
  await saveRecord({
    record: envelope('source-report', 'report-template', {
      name: 'Property valuations',
      period: 'annual',
      revision: 1,
      sections: [{ id: 'assets', type: 'assets', title: 'Assets' }],
    }),
  });
  const run = await runReport({
    templateId: 'source-report',
    asOf: '2026-06-01',
    requestId: 'property-report',
  });
  expect(run.data.sections[0]?.rows[0]).toMatchObject({
    value: 33000000,
    sourceEstimates:
      'tax: $300,000.00 (2026-01-01) · https://tax.example/home; zillow: $360,000.00 (2026-01-01) · https://zillow.example/home',
  });
  const archived = JSON.stringify(run.data);
  await updateAssetSource(
    await sourceUpdate('tax', 34000000, '2026-06-01', {
      name: 'County assessment',
      url: 'https://county.example/updated',
    }),
  );
  expect(
    JSON.stringify(
      (await getState()).records.find(item => item.id === run.id)?.data,
    ),
  ).toBe(archived);
  const exported = safeUnzip((await exportForActualBudget()).archive);
  expect(
    new TextDecoder().decode(exported['cfm-records-and-audit.json']),
  ).toContain('https://tax.example/home');
});

test('a source-valued property can be disposed without losing its source history', async () => {
  const { accountId } = await propertyWithSources();
  await updateAssetSource(await sourceUpdate('tax', 30000000));
  const asset = getCfmRecords((await getState()).records, 'asset')[0]!;
  await saveRecord({
    record: { ...asset, data: { ...asset.data, disposalDate: '2026-06-01' } },
  });
  await valueAssetAccount({
    assetId: 'home',
    date: '2026-06-01',
    value: 0,
    reason: 'Disposed home',
    requestId: 'dispose-home',
  });
  const state = await getState();
  expect(getAccountBalances(state.transactions, '2026-05-31')[accountId]).toBe(
    30000000,
  );
  expect(getAccountBalances(state.transactions, '2026-06-01')[accountId]).toBe(
    0,
  );
  expect(
    getCfmRecords(state.records, 'asset')[0]!.data.valuationSources?.[0]
      .readings,
  ).toHaveLength(1);
  await expect(
    updateAssetSource(await sourceUpdate('tax', 31000000, '2026-07-01')),
  ).rejects.toThrow('holding period');
});

test('annual saves replace all twelve monthly amounts, preserve revisions and undo both together', async () => {
  const original = await saveRecord({
    record: envelope('annual-auto', 'annual-plan', {
      categoryId: 'tickets',
      year: 2026,
      amount: 120001,
      currency: 'USD',
      revision: 1,
    }),
  });
  const amounts = () =>
    db.all<{ month: number; amount: number }>(
      'SELECT month,amount FROM zero_budgets WHERE category=? ORDER BY month',
      ['tickets'],
    );
  const before = await amounts();
  expect(before).toHaveLength(12);
  expect(before.reduce((total, row) => total + row.amount, 0)).toBe(120001);
  await withUndo(() =>
    saveRecord({
      record: { ...original, data: { ...original.data, amount: 240000 } },
    }),
  );
  expect((await amounts()).map(row => row.amount)).toEqual(
    Array(12).fill(20000),
  );
  const revised = (await getState()).records.find(
    row => row.id === original.id,
  )!;
  expect(revised.data.revision).toBe(2);
  expect(
    (await getState()).records.some(
      row =>
        row.kind === 'audit' &&
        row.data.recordId === original.id &&
        row.data.before &&
        typeof row.data.before === 'object' &&
        Reflect.get(row.data.before, 'data')?.amount === 120001,
    ),
  ).toBe(true);
  await undo();
  expect(await amounts()).toEqual(before);
  expect(
    (await getState()).records.find(row => row.id === original.id)?.data
      .revision,
  ).toBe(1);
});

test('year-only categories are created with their plan and remain ordinary exportable ledger categories', async () => {
  const input = {
    record: {
      id: 'year-trip',
      kind: 'annual-plan' as const,
      updatedAt: new Date().toISOString(),
      data: {
        categoryId: 'new',
        year: 2026,
        amount: 120000,
        currency: 'USD',
        revision: 1,
      },
    },
    newCategory: { name: 'One-time trip', groupId: 'expenses' },
    requestId: 'one-time-trip',
  };
  const record = await withUndo(() => saveAnnualPlan(input));
  await saveAnnualPlan(input);
  const state = await getState();
  const categoryId = String(record.data.categoryId);
  expect(state.categories.filter(row => row.id === categoryId)).toHaveLength(1);
  expect(isCfmCategoryVisible(state.records, categoryId, [2026])).toBe(true);
  expect(isCfmCategoryVisible(state.records, categoryId, [2027])).toBe(false);
  expect(isCfmCategoryVisible(state.records, categoryId, [2025, 2026])).toBe(
    true,
  );
  const exported = await exportForActualBudget();
  const target = await sqlite.openDatabase(
    Buffer.from(safeUnzip(exported.data)['db.sqlite']!),
  );
  try {
    expect(
      sqlite.runQuery(
        target,
        'SELECT name FROM categories WHERE id=?',
        [categoryId],
        true,
      ),
    ).toMatchObject([{ name: 'One-time trip' }]);
    expect(
      sqlite.runQuery(
        target,
        'SELECT SUM(amount) as amount FROM zero_budgets WHERE category=?',
        [categoryId],
        true,
      ),
    ).toMatchObject([{ amount: 120000 }]);
  } finally {
    sqlite.closeDatabase(target);
  }
  expect(
    new TextDecoder().decode(
      safeUnzip(exported.archive)['cfm-records-and-audit.json'],
    ),
  ).toContain('category-scope');
  await undo();
  expect((await getState()).categories.some(row => row.id === categoryId)).toBe(
    false,
  );
});

test('quick asset creation retries safely and undoes its account, value and policy together', async () => {
  const input = {
    name: 'New house',
    kind: 'asset' as const,
    initialBalance: 30000000,
    date: '2026-01-01',
    currency: 'USD',
    method: 'source-average' as const,
    requestId: 'quick-house',
  };
  const created = await withUndo(() => createAsset(input));
  expect(await createAsset(input)).toEqual(created);
  const state = await getState();
  expect(
    getCfmRecords(state.records, 'asset').find(
      row => row.id === created.assetId,
    )?.data.policy.method,
  ).toBe('source-average');
  expect(
    getAccountBalances(state.transactions, '2026-01-01')[created.accountId],
  ).toBe(30000000);
  await undo();
  expect(
    (await getState()).accounts.some(row => row.id === created.accountId),
  ).toBe(false);
});

test('AR/AP setup reuses a manual account without changing its history or creates a new zero-balance account', async () => {
  await account('existing-ar');
  await db.insertTransaction({
    id: 'old-ar',
    account: 'existing-ar',
    date: '2025-01-01',
    amount: 15000,
  });
  await ensureObligationAccount({
    accountId: 'existing-ar',
    direction: 'receivable',
    date: '2026-01-01',
    currency: 'USD',
    requestId: 'reuse-ar',
  });
  const created = await ensureObligationAccount({
    name: 'Amounts payable',
    direction: 'payable',
    date: '2026-01-01',
    currency: 'USD',
    requestId: 'create-ap',
  });
  const state = await getState();
  expect(
    getAccountBalances(state.transactions, '2026-01-01')['existing-ar'],
  ).toBe(15000);
  expect(
    state.transactions.filter(row => row.account === created.accountId),
  ).toHaveLength(0);
  expect(
    getCfmRecords(state.records, 'classification').find(
      row => row.data.accountId === created.accountId,
    )?.data.kind,
  ).toBe('payable');
});

test('editing an account classification preserves dates and rejects conflicting duplicate rows', async () => {
  await account('classify-me', false);
  const original = await saveRecord({
    record: envelope('first-class', 'classification', {
      accountId: 'classify-me',
      kind: 'cash',
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: true,
    }),
  });
  await saveRecord({
    record: { ...original, data: { ...original.data, restricted: true } },
  });
  await expect(
    saveRecord({
      record: envelope('duplicate-class', 'classification', original.data),
    }),
  ).rejects.toThrow('already exists');
  await saveRecord({
    record: envelope('later-class', 'classification', {
      ...original.data,
      effectiveDate: '2026-02-01',
      isLiquid: false,
    }),
  });
  expect(
    getCfmRecords((await getState()).records, 'classification'),
  ).toHaveLength(2);
});

test('CFM chart widgets are archived for upstream while balances and native categories remain intact', async () => {
  await db.insertWithSchema('dashboard', {
    id: 'annual-widget',
    type: 'cfm-annual-plan-card',
    width: 4,
    height: 3,
    x: 0,
    y: 0,
    meta: JSON.stringify({ year: 2026 }),
    dashboard_page_id: 'default',
  });
  const exported = await exportForActualBudget();
  const target = await sqlite.openDatabase(
    Buffer.from(safeUnzip(exported.data)['db.sqlite']!),
  );
  try {
    expect(
      sqlite.runQuery(
        target,
        "SELECT id FROM dashboard WHERE type='cfm-annual-plan-card'",
        [],
        true,
      ),
    ).toHaveLength(0);
  } finally {
    sqlite.closeDatabase(target);
  }
  expect(
    new TextDecoder().decode(
      safeUnzip(exported.archive)['cfm-records-and-audit.json'],
    ),
  ).toContain('annual-widget');
});

test('bulk classification saves all changed rows atomically, retries safely and undoes together', async () => {
  await account('one');
  await account('two');
  const records = ['one', 'two'].map(id => ({
    id: 'bulk-' + id,
    kind: 'classification' as const,
    updatedAt: '2026-01-01T00:00:00.000Z',
    data: {
      accountId: id,
      kind: 'asset' as const,
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: false,
    },
  }));
  const input = { records, requestId: 'bulk-save' };
  await withUndo(() => saveClassifications(input));
  await saveClassifications(input);
  expect(
    getCfmRecords((await getState()).records, 'classification')
      .map(record => record.data.accountId)
      .sort(),
  ).toEqual(['one', 'two']);
  await undo();
  expect(
    getCfmRecords((await getState()).records, 'classification'),
  ).toHaveLength(0);
  await expect(
    saveClassifications({
      records: [
        records[0],
        { ...records[1], data: { ...records[1].data, paymentDay: 32 } },
      ],
      requestId: 'invalid-bulk',
    }),
  ).rejects.toThrow('between 1 and 31');
  expect(
    getCfmRecords((await getState()).records, 'classification'),
  ).toHaveLength(0);
});

test('bulk classification stale checks leave every pending row unchanged', async () => {
  await account('one');
  await account('two');
  const first = await saveRecord({
    record: envelope('first', 'classification', {
      accountId: 'one',
      kind: 'cash',
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: true,
    }),
  });
  const second = await saveRecord({
    record: envelope('second', 'classification', {
      accountId: 'two',
      kind: 'cash',
      effectiveDate: '2026-01-01',
      currency: 'USD',
      isLiquid: true,
    }),
  });
  const classifications = getCfmRecords([first, second], 'classification');
  await saveRecord({
    record: { ...first, data: { ...first.data, restricted: true } },
  });
  await expect(
    saveClassifications({
      records: classifications.map(item => ({
        ...item,
        data: { ...item.data, isLiquid: false },
      })),
      requestId: 'stale-bulk',
    }),
  ).rejects.toThrow('changed');
  const state = getCfmRecords((await getState()).records, 'classification');
  expect(state.every(item => item.data.isLiquid)).toBe(true);
  expect(state.find(item => item.id === 'first')?.data.restricted).toBe(true);
});

test('asset creation accepts a complete depreciation policy and a separate tracking-account name', async () => {
  const result = await createAsset({
    name: 'Computer equipment',
    accountName: 'Equipment tracking',
    kind: 'asset',
    initialBalance: 120000,
    date: '2026-01-01',
    currency: 'USD',
    policy: {
      method: 'straight-line',
      effectiveDate: '2026-01-01',
      baseValue: 120000,
      residualValue: 12000,
      usefulLifeMonths: 36,
      postingFrequency: 'annually',
    },
    requestId: 'depreciating-asset',
  });
  const state = await getState();
  expect(
    state.accounts.find(item => item.id === result.accountId),
  ).toMatchObject({ name: 'Equipment tracking', offbudget: true });
  expect(
    getCfmRecords(state.records, 'asset').find(
      item => item.id === result.assetId,
    )?.data,
  ).toMatchObject({
    name: 'Computer equipment',
    policy: {
      method: 'straight-line',
      usefulLifeMonths: 36,
      residualValue: 12000,
      postingFrequency: 'annually',
    },
  });
});

test('dated annual expense notes survive revision, compatibility export and native recovery', async () => {
  const record = await saveRecord({
    record: envelope('annual-notes', 'annual-plan', {
      categoryId: 'tickets',
      year: 2026,
      amount: 120000,
      currency: 'USD',
      revision: 1,
      datedAmounts: [
        {
          date: '2026-11-15',
          amount: 120000,
          notes: 'Annual theatre subscription',
        },
      ],
    }),
  });
  await saveRecord({
    record: {
      ...record,
      data: { ...record.data, notes: 'Revised description' },
    },
  });
  const exported = await exportForActualBudget();
  expect(
    new TextDecoder().decode(
      safeUnzip(exported.archive)['cfm-records-and-audit.json'],
    ),
  ).toContain('Annual theatre subscription');
  const backup = await sqlite.openDatabase(
    Buffer.from(
      safeUnzip(safeUnzip(exported.archive)['full-cfm-backup.zip'])[
        'db.sqlite'
      ],
    ),
  );
  try {
    expect((await convertCfmDatabase(backup)).checkpoints).toEqual(
      exported.receipt.accounts,
    );
  } finally {
    sqlite.closeDatabase(backup);
  }
});

test('current asset account values follow depreciation without rewriting dated ledger history', async () => {
  const { accountId } = await createAsset({
    name: 'Office equipment',
    kind: 'asset',
    initialBalance: 120000,
    date: '2026-01-01',
    currency: 'USD',
    requestId: 'display-equipment',
    policy: {
      method: 'straight-line',
      effectiveDate: '2026-01-01',
      usefulLifeMonths: 12,
      residualValue: 0,
      postingFrequency: 'monthly',
    },
  });
  const before = (await getState()).transactions;
  expect((await getAssetAccountValues({ asOf: '2026-07-01' })).values).toEqual([
    { accountId, groupId: null, value: 60000, ledgerBalance: 120000 },
  ]);
  const asset = getCfmRecords((await getState()).records, 'asset')[0]!;
  await valueAssetAccount({
    assetId: asset.id,
    date: '2026-07-01',
    value: 60000,
    modeled: true,
    requestId: 'display-post-july',
  });
  expect(
    (await getAssetAccountValues({ asOf: '2026-08-01' })).values[0],
  ).toMatchObject({ value: 50000, ledgerBalance: 60000 });
  expect(
    getAccountBalances((await getState()).transactions, '2026-01-01')[
      accountId
    ],
  ).toBe(120000);
  expect(
    (await getAssetAccountValues({ asOf: '2026-07-01' })).values[0]?.value,
  ).toBe(60000);
  expect(before).toHaveLength(1);
});

test.each(['envelope', 'tracking'])(
  'annual allocations and revisions fund the active monthly budget (%s)',
  async budgetType => {
    db.runQuery("INSERT INTO preferences (id,value) VALUES ('budgetType',?)", [
      budgetType,
    ]);
    const table =
      budgetType === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
    const monthlyAmounts = Array.from({ length: 12 }, (_, i) => (i + 1) * 1000);
    const input = {
      record: {
        id: 'fund-months',
        kind: 'annual-plan' as const,
        updatedAt: new Date().toISOString(),
        data: {
          year: 2027,
          categoryId: 'tickets',
          amount: 78500,
          currency: 'USD',
          revision: 1,
          allocationMethod: 'monthly' as const,
          monthlyAmounts,
          datedAmounts: [{ date: '2027-07-20', amount: 500 }],
        },
      },
      requestId: 'fund-months-save',
    };
    const saved = await saveAnnualPlan(input);
    const rows = () =>
      db.all<{ month: number; amount: number }>(
        'SELECT month,amount FROM ' +
          table +
          ' WHERE category=? ORDER BY month',
        ['tickets'],
      );
    expect((await rows()).map(row => row.amount)).toEqual(
      monthlyAmounts.map((v, i) => v + (i === 6 ? 500 : 0)),
    );
    const plan = getCfmRecords([saved], 'annual-plan')[0]!;
    const revised = monthlyAmounts.map((v, i) => v + (i === 0 ? 100 : 0));
    await withUndo(() =>
      saveAnnualPlan({
        record: {
          ...plan,
          data: { ...plan.data, amount: 78600, monthlyAmounts: revised },
        },
        requestId: 'fund-months-revise',
      }),
    );
    expect((await rows())[0]).toEqual({ month: 202701, amount: 1100 });
    await undo();
    expect((await rows())[0]).toEqual({ month: 202701, amount: 1000 });
  },
);

// @ts-strict-ignore
import type { Database } from '@jlongster/sql.js';

import { captureBreadcrumb } from '#platform/exceptions';
import { logger } from '#platform/server/log';
import * as sqlite from '#platform/server/sqlite';
import { sheetForMonth } from '#shared/months';
import * as Platform from '#shared/platform';

import type * as DbModule from './db';
import type {
  DbPreference,
  DbReflectBudget,
  DbZeroBudget,
  DbZeroBudgetMonth,
} from './db';
import { Spreadsheet } from './spreadsheet/spreadsheet';
import { resolveName } from './spreadsheet/util';

let globalSheet: Spreadsheet;
let globalOnChange;
let globalCacheDb;
let globalCacheTarget;

export function get(): Spreadsheet {
  return globalSheet;
}

// Prepared once per database: a cold build writes hundreds of thousands of
// rows, and preparing the statement for each one dominated the write.
const cacheInsertStatements = new WeakMap();

async function updateSpreadsheetCache(rawDb, names: string[]) {
  const generation = sqlite.getDatabaseGeneration(rawDb);
  const cached = cacheInsertStatements.get(rawDb);
  let insert = cached?.generation === generation ? cached.statement : undefined;
  if (!insert) {
    insert = sqlite.prepare(
      rawDb,
      'INSERT OR REPLACE INTO kvcache (key, value) VALUES (?, ?)',
    );
    cacheInsertStatements.set(rawDb, { generation, statement: insert });
  }

  sqlite.transaction(rawDb, () => {
    names.forEach(name => {
      const node = globalSheet._getNode(name);

      // Don't cache query nodes yet
      if (node.sql == null) {
        sqlite.runQuery(rawDb, insert, [name, JSON.stringify(node.value)]);
      }
    });
  });
}

function setCacheStatus(
  mainDb: Database,
  cacheDb: Database,
  { clean }: { clean: boolean },
) {
  if (clean) {
    // Generate random number and stick in both places
    const num = Math.random() * 10000000;
    sqlite.runQuery(
      cacheDb,
      'INSERT OR REPLACE INTO kvcache_key (id, key) VALUES (1, ?)',
      [num],
    );

    if (mainDb) {
      sqlite.runQuery(
        mainDb,
        'INSERT OR REPLACE INTO kvcache_key (id, key) VALUES (1, ?)',
        [num],
      );
    }
  } else {
    sqlite.runQuery(cacheDb, 'DELETE FROM kvcache_key');
  }
}

function isCacheDirty(mainDb: Database, cacheDb: Database): boolean {
  let rows = sqlite.runQuery<{ key?: number }>(
    cacheDb,
    'SELECT key FROM kvcache_key WHERE id = 1',
    [],
    true,
  );
  const num = rows.length === 0 ? null : rows[0].key;

  if (num == null) {
    return true;
  }

  if (mainDb) {
    const rows = sqlite.runQuery<{ key?: number }>(
      mainDb,
      'SELECT key FROM kvcache_key WHERE id = 1',
      [],
      true,
    );
    if (rows.length === 0 || rows[0].key !== num) {
      return true;
    }
  }

  // Always also check if there is anything in `kvcache`. We ask for one item;
  // if we didn't get back anything it's empty so there is no cache
  rows = sqlite.runQuery(cacheDb, 'SELECT * FROM kvcache LIMIT 1', [], true);
  return rows.length === 0;
}

export async function loadSpreadsheet(
  db,
  onSheetChange?,
): Promise<Spreadsheet> {
  const cacheEnabled = process.env.NODE_ENV !== 'test';
  const mainDb = db.getDatabase();
  let cacheDb;

  if (!Platform.isBrowser && cacheEnabled) {
    // Desktop apps use a separate database for the cache. This is because it is
    // much more likely to directly work with files on desktop, and this makes
    // it a lot clearer what the true filesize of the main db is (and avoid
    // copying the cache data around).
    const cachePath = db
      .getDatabasePath()
      .replace(/db\.sqlite$/, 'cache.sqlite');
    globalCacheDb = cacheDb = await sqlite.openDatabase(cachePath);

    sqlite.execQuery(
      cacheDb,
      `
        CREATE TABLE IF NOT EXISTS kvcache (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS kvcache_key (id INTEGER PRIMARY KEY, key REAL)
      `,
    );
  } else {
    // All other platforms use the same database for cache
    cacheDb = mainDb;
  }

  let sheet;
  globalCacheTarget = cacheEnabled ? cacheDb : null;
  if (cacheEnabled) {
    sheet = new Spreadsheet(
      updateSpreadsheetCache.bind(null, cacheDb),
      setCacheStatus.bind(null, mainDb, cacheDb),
    );
  } else {
    sheet = new Spreadsheet();
  }

  captureBreadcrumb({
    message: 'loading spreadsheet',
    category: 'server',
  });

  globalSheet = sheet;
  globalOnChange = onSheetChange;

  if (onSheetChange) {
    sheet.addEventListener('change', onSheetChange);
  }

  if (cacheEnabled && !isCacheDirty(mainDb, cacheDb)) {
    const cachedRows = sqlite.runQuery<{ key?: number; value: string }>(
      cacheDb,
      'SELECT * FROM kvcache',
      [],
      true,
    );
    logger.log(`Loaded spreadsheet from cache (${cachedRows.length} items)`);

    for (const row of cachedRows) {
      const parsed = JSON.parse(row.value);
      sheet.load(row.key, parsed);
    }
  } else {
    logger.log('Loading fresh spreadsheet');
    await loadUserBudgets(db);
  }

  captureBreadcrumb({
    message: 'loaded spreadsheet',
    category: 'server',
  });

  return sheet;
}

export function unloadSpreadsheet(): void {
  if (globalSheet) {
    // TODO: Should wait for the sheet to finish
    globalSheet.unload();
    globalSheet = null;
  }

  if (globalCacheDb) {
    sqlite.closeDatabase(globalCacheDb);
    globalCacheDb = null;
  }
  globalCacheTarget = null;
}

export function clearCache(): void {
  if (globalCacheTarget) {
    sqlite.runQuery(globalCacheTarget, 'DELETE FROM kvcache');
  }
}

export async function reloadSpreadsheet(db): Promise<Spreadsheet> {
  if (globalSheet) {
    unloadSpreadsheet();
    return loadSpreadsheet(db, globalOnChange);
  }
}

export async function loadUserBudgets(db: typeof DbModule): Promise<void> {
  await refreshBudgetInputs(db);
}

/**
 * Database rows are authoritative; a warm spreadsheet may still contain values
 * from an older cache or the other budget mode. Only dirty changed input cells
 * so their summaries and carryovers recompute without rebuilding the ledger.
 */
export async function refreshBudgetInputs(
  db: typeof DbModule,
  month?: string,
): Promise<number> {
  const sheet = globalSheet;
  const { value: budgetType = 'envelope' } =
    (await db.first<Pick<DbPreference, 'value'>>(
      'SELECT value FROM preferences WHERE id = ?',
      ['budgetType'],
    )) ?? {};
  const table = budgetType === 'tracking' ? 'reflect_budgets' : 'zero_budgets';
  const dbMonth = month ? Number(month.replace('-', '')) : undefined;
  const budgets = await db.all<DbReflectBudget | DbZeroBudget>(
    `SELECT b.* FROM ${table} b
      JOIN categories c ON c.id = b.category
      WHERE c.tombstone = 0${month ? ' AND b.month = ?' : ''}`,
    month ? [dbMonth] : [],
  );
  // Finish reads before starting the spreadsheet transaction: monthly prewarms
  // can run concurrently, and no await should hold another one's transaction open.
  const budgetMonths =
    budgetType !== 'tracking'
      ? await db.all<DbZeroBudgetMonth>(
          `SELECT * FROM zero_budget_months${month ? ' WHERE id = ?' : ''}`,
          month ? [dbMonth] : [],
        )
      : [];
  const inputs = new Map<string, number | boolean | null>();
  for (const budget of budgets) {
    if (budget.month && budget.category) {
      const prefix = `budget${budget.month}!`;
      inputs.set(prefix + 'budget-' + budget.category, budget.amount ?? 0);
      inputs.set(
        prefix + 'carryover-' + budget.category,
        budget.carryover === 1,
      );
      inputs.set(prefix + 'goal-' + budget.category, budget.goal ?? null);
      inputs.set(
        prefix + 'long-goal-' + budget.category,
        budget.long_goal ?? null,
      );
    }
  }
  for (const budgetMonth of budgetMonths) {
    inputs.set(
      sheetForMonth(budgetMonth.id) + '!buffered',
      budgetMonth.buffered ?? 0,
    );
  }
  // A missing allocation is zero, not a leftover cached allocation from the
  // inactive mode. Leave derived cells intact; the graph recalculates dependents.
  const prefix = month ? `budget${dbMonth}!` : 'budget';
  for (const name of sheet.getNodes().keys()) {
    if (!name.startsWith(prefix) || inputs.has(name)) continue;
    const match = /^budget\d{6}!(budget|carryover|goal|long-goal)-.+$/.exec(
      name,
    );
    if (match) {
      inputs.set(
        name,
        match[1] === 'budget' ? 0 : match[1] === 'carryover' ? false : null,
      );
    } else if (
      budgetType !== 'tracking' &&
      /^budget\d{6}!buffered$/.test(name)
    ) {
      inputs.set(name, 0);
    }
  }
  let changed = 0;
  sheet.startTransaction();
  try {
    for (const [name, value] of inputs) {
      if (sheet.getNodes().get(name)?.value !== value) {
        sheet.set(name, value);
        changed++;
      }
    }
  } finally {
    sheet.endTransaction();
  }
  return changed;
}

export function getCell(sheet: string, name: string) {
  return globalSheet._getNode(resolveName(sheet, name));
}

export function getCellValue(
  sheet: string,
  name: string,
): string | number | boolean {
  return globalSheet.getValue(resolveName(sheet, name));
}

export function startTransaction(): void {
  if (globalSheet) {
    globalSheet.startTransaction();
  }
}

export function endTransaction(): void {
  if (globalSheet) {
    globalSheet.endTransaction();
  }
}

export function waitOnSpreadsheet(): Promise<void> {
  return new Promise(resolve => {
    if (globalSheet) {
      globalSheet.onFinish(resolve);
    } else {
      resolve(undefined);
    }
  });
}

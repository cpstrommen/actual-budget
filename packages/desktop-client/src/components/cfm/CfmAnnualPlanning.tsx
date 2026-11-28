import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import {
  getAnnualPlanPerformance,
  getAnnualPlanTotals,
  getCfmRecords,
  validateCfmRecord,
} from '@actual-app/core/shared/cfm';
import type {
  CfmAnnualPlan,
  CfmRecord,
  CfmState,
} from '@actual-app/core/types/models/cfm';
import { addYears, format, parseISO } from 'date-fns';

import { Link } from '#components/common/Link';

import { CfmAnnualChart } from './CfmAnnualChart';
import { CfmAnnualPlanEditor } from './CfmAnnualPlanEditor';
import type { SaveAnnualPlan } from './CfmAnnualPlanEditor';
import { CfmDialog } from './CfmDialog';
import { isAnnualPlan } from './records';
import {
  Action,
  Cell,
  Choice,
  DataTable,
  gridStyle,
  Money,
  moneyInput,
  Panel,
} from './ui';
import type { DeleteRecord, SaveRecord } from './ui';

type Props = {
  state: CfmState;
  asOf: string;
  save: SaveRecord;
  savePlan: SaveAnnualPlan;
  remove: DeleteRecord;
  busy: boolean;
  onError: (error: unknown) => void;
  error?: string;
  clearError?: () => void;
};
export function CfmAnnualPlanning({
  state,
  asOf,
  save,
  savePlan,
  remove,
  busy,
  onError,
  error,
  clearError,
}: Props) {
  const { t } = useTranslation();
  const [year, setYear] = useState(asOf.slice(0, 4));
  const [fullMonth, setFullMonth] = useState(false);
  const [history, setHistory] = useState<CfmRecord<CfmAnnualPlan> | null>(null);
  const [editor, setEditor] = useState<{
    record?: CfmRecord<CfmAnnualPlan>;
    year: number;
  } | null>(null);
  const plans = state.records
    .filter(isAnnualPlan)
    .filter(record => record.data.year === Number(year));
  const totals = getAnnualPlanTotals(plans.map(record => record.data));
  const options = [
    ...new Set([
      ...Array.from(
        { length: 41 },
        (_, index) => Number(asOf.slice(0, 4)) - 10 + index,
      ),
      ...state.records.filter(isAnnualPlan).map(record => record.data.year),
      Number(year) - 1,
      Number(year),
      Number(year) + 1,
    ]),
  ]
    .filter(value => value >= 1000 && value <= 9998)
    .sort((a, b) => a - b)
    .map(value => [String(value), String(value)] satisfies [string, string]);
  return (
    <>
      {editor && (
        <CfmAnnualPlanEditor
          state={state}
          year={editor.year}
          record={editor.record}
          asOf={asOf}
          busy={busy}
          error={error}
          save={savePlan}
          close={() => setEditor(null)}
          onError={onError}
        />
      )}
      {history && (
        <CfmDialog
          title={t('Annual plan revision history')}
          close={() => setHistory(null)}
        >
          <DataTable
            headers={[
              t('Revision'),
              t('Last revised'),
              t('Annual amount'),
              t('Monthly allocations'),
            ]}
          >
            {(() => {
              const revisions: CfmRecord<CfmAnnualPlan>[] = [history];
              for (const audit of state.records.filter(
                item =>
                  item.kind === 'audit' && item.data.recordId === history.id,
              )) {
                const before = audit.data.before;
                if (before && typeof before === 'object') {
                  try {
                    validateCfmRecord(before);
                    const prior = getCfmRecords([before], 'annual-plan')[0];
                    if (prior) revisions.push(prior);
                  } catch {
                    /* Ignore unrelated legacy audit payloads. */
                  }
                }
              }
              return revisions
                .sort((a, b) => b.data.revision - a.data.revision)
                .map(record => (
                  <tr key={record.data.revision}>
                    <Cell>{record.data.revision}</Cell>
                    <Cell>{new Date(record.updatedAt).toLocaleString()}</Cell>
                    <Cell right>
                      <Money amount={record.data.amount} />
                    </Cell>
                    <Cell>
                      {getAnnualPlanPerformance(
                        record.data,
                        [],
                        `${record.data.year}-12-31`,
                      )
                        .monthlyAmounts.map(moneyInput)
                        .join(' · ')}
                    </Cell>
                  </tr>
                ));
            })()}
          </DataTable>
        </CfmDialog>
      )}

      <Panel title={t('Annual plan and year-to-date performance')}>
        <p>
          <Trans>
            Annual budgets use the same categories as your monthly budget.
          </Trans>{' '}
          <Link variant="internal" to={`/budget?month=${year}-01`}>
            <Trans>Manage budget categories</Trans>
          </Link>
          {' · '}
          <Link
            variant="internal"
            to={`/budget?month=${year}-${asOf.startsWith(year) ? asOf.slice(5, 7) : '01'}`}
          >
            <Trans>View monthly budget for this year</Trans>
          </Link>
        </p>
        <div style={gridStyle}>
          <div style={{ display: 'flex', alignItems: 'end', gap: 8 }}>
            <Button
              aria-label={t('Previous year')}
              isDisabled={Number(year) <= 1000 || busy}
              onPress={() => setYear(String(Number(year) - 1))}
            >
              ←
            </Button>
            <div style={{ flex: 1 }}>
              <Choice
                label={t('Year')}
                value={year}
                onChange={setYear}
                options={options}
              />
            </div>
            <Button
              aria-label={t('Next year')}
              isDisabled={Number(year) >= 9998 || busy}
              onPress={() => setYear(String(Number(year) + 1))}
            >
              →
            </Button>
          </div>
          <label>
            <input
              type="checkbox"
              checked={fullMonth}
              onChange={event => setFullMonth(event.target.checked)}
            />{' '}
            <Trans>Include full current-month expectation</Trans>
          </label>
        </div>
        <p>
          <Trans>
            Saving an item updates its twelve monthly budget amounts for this
            year. Positive expense variance means over plan. Refunds reduce
            actual spending.
          </Trans>
        </p>
        <DataTable
          headers={[
            t('Category'),
            t('Revision'),
            t('Last revised'),
            t('Annual plan'),
            t('Expected YTD'),
            t('Actual YTD'),
            t('Variance'),
            t('Annual allowance remaining'),
            t('Actions'),
          ]}
        >
          {plans.map(record => {
            const performance = getAnnualPlanPerformance(
              record.data,
              state.transactions,
              asOf,
              fullMonth ? 'full-month' : 'prorated',
            );
            return (
              <tr key={record.id}>
                <Cell>
                  {state.categories.find(
                    category => category.id === record.data.categoryId,
                  )?.name ?? record.data.categoryId}
                </Cell>
                <Cell>
                  <Action onPress={() => setHistory(record)}>
                    {String(record.data.revision)}
                  </Action>
                </Cell>
                <Cell>
                  {new Date(record.updatedAt).toLocaleString()}
                  <br />
                  <Action onPress={() => setHistory(record)}>
                    <Trans>View revision history</Trans>
                  </Action>
                </Cell>
                <Cell right>
                  <Money amount={performance.annualAmount} />
                </Cell>
                <Cell right>
                  <Money amount={performance.expectedYtd} />
                </Cell>
                <Cell right>
                  <Money amount={performance.actualYtd} />
                </Cell>
                <Cell right>
                  <Money amount={performance.variance} />
                </Cell>
                <Cell right>
                  <Money amount={performance.remaining} />
                </Cell>
                <Cell>
                  <Action
                    onPress={() => {
                      clearError?.();
                      setEditor({ record, year: record.data.year });
                    }}
                  >
                    <Trans>Edit</Trans>
                  </Action>
                  <Action
                    disabled={busy}
                    onPress={() => {
                      void save('annual-plan', {
                        ...record.data,
                        year: record.data.year + 1,
                        revision: 1,
                        datedAmounts: record.data.datedAmounts?.map(item => ({
                          ...item,
                          date: format(
                            addYears(parseISO(item.date), 1),
                            'yyyy-MM-dd',
                          ),
                        })),
                      });
                    }}
                  >
                    <Trans>Copy to next year</Trans>
                  </Action>
                  <details>
                    <summary>
                      <Trans>Monthly funding preview</Trans>
                    </summary>
                    <DataTable headers={[t('Month'), t('Planned amount')]}>
                      {performance.monthlyAmounts.map((amount, index) => {
                        const month = `${year}-${String(index + 1).padStart(2, '0')}`;
                        return (
                          <tr key={month}>
                            <Cell>
                              <Link
                                variant="internal"
                                to={`/budget?month=${month}`}
                              >
                                {month}
                              </Link>
                            </Cell>
                            <Cell right>
                              <Money amount={amount} />
                            </Cell>
                          </tr>
                        );
                      })}
                    </DataTable>
                  </details>
                  <Action
                    disabled={busy}
                    onPress={() => {
                      void remove(record);
                    }}
                  >
                    <Trans>Delete</Trans>
                  </Action>
                </Cell>
              </tr>
            );
          })}
          <tr data-testid="annual-plan-total">
            <Cell>
              <strong>
                <Trans>Total annual plan</Trans>
              </strong>
            </Cell>
            <Cell />
            <Cell />
            <Cell right>
              <strong>
                <Money amount={totals.annual} />
              </strong>
            </Cell>
            <Cell />
            <Cell />
            <Cell />
            <Cell />
            <Cell />
          </tr>
        </DataTable>
        <p data-testid="annual-plan-monthly-average">
          <Trans>Average monthly plan:</Trans>{' '}
          <Money amount={totals.averageMonthly} />
        </p>
        <p>
          <Button
            variant="primary"
            isDisabled={busy}
            onPress={() => {
              clearError?.();
              setEditor({ year: Number(year) });
            }}
          >
            <Trans>Add annual plan item</Trans>
          </Button>
        </p>
      </Panel>
      <Panel title={t('Annual expected vs actual')}>
        <CfmAnnualChart state={state} year={Number(year)} asOf={asOf} />
      </Panel>
    </>
  );
}

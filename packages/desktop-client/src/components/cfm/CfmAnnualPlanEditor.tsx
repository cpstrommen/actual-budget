import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import {
  allocateAnnualPlan,
  isCfmCategoryVisible,
  validateCfmAnnualPlan,
} from '@actual-app/core/shared/cfm';
import type {
  CfmAnnualPlan,
  CfmRecord,
  CfmState,
} from '@actual-app/core/types/models/cfm';

import { useCategories } from '#hooks/useCategories';

import { CfmDialog } from './CfmDialog';
import { isAnnualPlan } from './records';
import {
  Action,
  Cell,
  Choice,
  DataTable,
  Field,
  fieldStyle,
  gridStyle,
  Money,
  moneyInput,
  newId,
  parseMoney,
} from './ui';

export type SaveAnnualPlan = (input: {
  record: CfmRecord<CfmAnnualPlan>;
  newCategory?: { name: string; groupId: string };
  requestId: string;
}) => Promise<boolean>;
type Props = {
  state: CfmState;
  year: number;
  record?: CfmRecord<CfmAnnualPlan>;
  asOf: string;
  busy: boolean;
  error?: string;
  save: SaveAnnualPlan;
  close: () => void;
  onError: (error: unknown) => void;
};
type DatedRow = { id: string; date: string; amount: string; notes: string };

function readableAmount(value: string) {
  try {
    return parseMoney(value);
  } catch {
    return 0;
  }
}

export function CfmAnnualPlanEditor({
  state,
  year,
  record,
  asOf,
  busy,
  error,
  save,
  close,
  onError,
}: Props) {
  const { t } = useTranslation();
  const { data: categoryData } = useCategories();
  const groups = categoryData?.grouped.filter(group => !group.is_income) ?? [];
  const [categoryId, setCategoryId] = useState(record?.data.categoryId ?? '');
  const [categoryName, setCategoryName] = useState('');
  const [groupId, setGroupId] = useState('');
  const [amount, setAmount] = useState(
    record ? moneyInput(record.data.amount) : '',
  );
  const [method, setMethod] = useState<CfmAnnualPlan['allocationMethod']>(
    record?.data.allocationMethod ?? 'equal',
  );
  const [monthly, setMonthly] = useState(() =>
    Array.from({ length: 12 }, (_, index) =>
      moneyInput(record?.data.monthlyAmounts?.[index] ?? 0),
    ),
  );
  const [weights, setWeights] = useState(() =>
    Array.from({ length: 12 }, (_, index) =>
      String(record?.data.monthlyWeights?.[index] ?? 1),
    ),
  );
  const [dated, setDated] = useState<DatedRow[]>(
    () =>
      record?.data.datedAmounts?.map((item, index) => ({
        id: 'saved-' + index,
        date: item.date,
        amount: moneyInput(item.amount),
        notes: item.notes ?? '',
      })) ?? [],
  );
  const [notes, setNotes] = useState(record?.data.notes ?? '');
  const [planId] = useState(() => record?.id ?? newId());
  const [requestId] = useState(newId);
  const datedValues = dated.map(item => ({
    date: item.date,
    amount: readableAmount(item.amount),
    ...(item.notes.trim() ? { notes: item.notes.trim() } : {}),
  }));
  const datedTotal = datedValues.reduce(
    (total, item) => total + item.amount,
    0,
  );
  const monthlyDated = Array.from({ length: 12 }, (_, index) =>
    datedValues
      .filter(item => Number(item.date.slice(5, 7)) === index + 1)
      .reduce((total, item) => total + item.amount, 0),
  );
  function equalAmounts() {
    try {
      return allocateAnnualPlan({
        year,
        categoryId: categoryId || 'preview',
        amount: readableAmount(amount),
        currency: state.currency,
        revision: 1,
        allocationMethod: 'equal',
        datedAmounts: datedValues,
      }).map((value, index) => value - monthlyDated[index]);
    } catch {
      return Array<number>(12).fill(0);
    }
  }
  const categories = state.categories.filter(
    category =>
      !category.is_income &&
      isCfmCategoryVisible(state.records, category.id, [year]) &&
      !state.records
        .filter(isAnnualPlan)
        .some(
          plan =>
            plan.id !== record?.id &&
            plan.data.year === year &&
            plan.data.categoryId === category.id,
        ),
  );
  async function submit() {
    try {
      const data: CfmAnnualPlan = {
        year,
        categoryId: categoryId === '__new__' ? 'new-category' : categoryId,
        amount: parseMoney(amount),
        currency: state.currency,
        revision: (record?.data.revision ?? 0) + 1,
        allocationMethod: method,
        notes,
        datedAmounts: dated.map(item => ({
          date: item.date,
          amount: parseMoney(item.amount),
          ...(item.notes.trim() ? { notes: item.notes.trim() } : {}),
        })),
        ...(method === 'monthly'
          ? { monthlyAmounts: monthly.map(parseMoney) }
          : {}),
        ...(method === 'weighted'
          ? { monthlyWeights: weights.map(Number) }
          : {}),
      };
      validateCfmAnnualPlan(data);
      const success = await save({
        record: {
          id: planId,
          kind: 'annual-plan',
          updatedAt: record?.updatedAt ?? `${year}-01-01T00:00:00.000Z`,
          data,
        },
        ...(categoryId === '__new__'
          ? {
              newCategory: {
                name: categoryName,
                groupId: groupId || groups[0]?.id || '',
              },
            }
          : {}),
        requestId,
      });
      if (success) close();
    } catch (value) {
      onError(value);
    }
  }
  return (
    <CfmDialog
      title={record ? t('Edit annual plan item') : t('Add annual plan item')}
      close={close}
      busy={busy}
      error={error}
    >
      <p>{t('Plan year: {{year}}', { year })}</p>
      <form
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
          <div style={gridStyle}>
            {record ? (
              <Field label={t('Category')}>
                <input
                  style={fieldStyle}
                  value={
                    state.categories.find(
                      category => category.id === categoryId,
                    )?.name ?? categoryId
                  }
                  readOnly
                />
              </Field>
            ) : (
              <Choice
                label={t('Category')}
                value={categoryId}
                onChange={setCategoryId}
                options={[
                  ['', t('Select category')],
                  ['__new__', t('Add a new category for this year')],
                  ...categories.map(
                    category =>
                      [category.id, category.name] satisfies [string, string],
                  ),
                ]}
                required
              />
            )}
            {categoryId === '__new__' && (
              <>
                <Field label={t('New category name')}>
                  <input
                    style={fieldStyle}
                    value={categoryName}
                    onChange={event => setCategoryName(event.target.value)}
                    required
                  />
                </Field>
                <Choice
                  label={t('Category group')}
                  value={groupId || groups[0]?.id || ''}
                  onChange={setGroupId}
                  options={groups.map(group => [group.id, group.name])}
                  required
                />
              </>
            )}
            <Field label={t('Annual amount')}>
              <input
                style={fieldStyle}
                inputMode="decimal"
                value={amount}
                onChange={event => setAmount(event.target.value)}
                required
              />
            </Field>
            <Choice
              label={t('Distribution')}
              value={method ?? 'equal'}
              onChange={value => {
                if (
                  value === 'equal' ||
                  value === 'monthly' ||
                  value === 'weighted'
                ) {
                  if (value === 'monthly' && method !== 'monthly') {
                    setMonthly(equalAmounts().map(moneyInput));
                  }
                  setMethod(value);
                }
              }}
              options={[
                ['equal', t('Equal monthly amounts')],
                ['monthly', t('Custom monthly amounts')],
                ['weighted', t('Monthly weights')],
              ]}
            />
          </div>
          {method !== 'equal' && (
            <>
              <h3>
                <Trans>Monthly allocations</Trans>
              </h3>
              <p>
                <Trans>
                  Regular monthly amounts and dated one-off expenses together
                  must equal the annual amount.
                </Trans>
              </p>
              <DataTable
                headers={[
                  t('Month'),
                  method === 'weighted' ? t('Weight') : t('Regular amount'),
                  t('Dated one-off amounts'),
                ]}
              >
                {Array.from({ length: 12 }, (_, index) => {
                  const month = new Date(
                    Date.UTC(year, index, 1),
                  ).toLocaleDateString(undefined, {
                    month: 'long',
                    timeZone: 'UTC',
                  });
                  return (
                    <tr key={index}>
                      <Cell>{month}</Cell>
                      <Cell>
                        {method === 'weighted' ? (
                          <input
                            aria-label={t('{{month}} weight', { month })}
                            style={fieldStyle}
                            type="number"
                            min={0}
                            step={1}
                            value={weights[index]}
                            onChange={event =>
                              setWeights(
                                weights.map((item, key) =>
                                  key === index ? event.target.value : item,
                                ),
                              )
                            }
                            required
                          />
                        ) : (
                          <input
                            aria-label={t('{{month}} amount', { month })}
                            style={fieldStyle}
                            inputMode="decimal"
                            value={monthly[index]}
                            onChange={event =>
                              setMonthly(
                                monthly.map((item, key) =>
                                  key === index ? event.target.value : item,
                                ),
                              )
                            }
                            required
                          />
                        )}
                      </Cell>
                      <Cell right>
                        <Money amount={monthlyDated[index]} />
                      </Cell>
                    </tr>
                  );
                })}
              </DataTable>
              {method === 'monthly' && (
                <p>
                  <Trans>Allocation total:</Trans>{' '}
                  <Money
                    amount={monthly.reduce(
                      (total, item) => total + readableAmount(item),
                      datedTotal,
                    )}
                  />
                </p>
              )}
            </>
          )}
          <h3>
            <Trans>Dated one-off expenses</Trans>
          </h3>
          <p>
            <Trans>
              These amounts are included in the annual total. Give each expense
              a date, amount, and optional description.
            </Trans>
          </p>
          <DataTable
            headers={[t('Date'), t('Amount'), t('Expense note'), t('Actions')]}
          >
            {dated.map((item, index) => (
              <tr key={item.id}>
                <Cell>
                  <input
                    aria-label={t('One-off date {{row}}', { row: index + 1 })}
                    style={fieldStyle}
                    type="date"
                    min={`${year}-01-01`}
                    max={`${year}-12-31`}
                    value={item.date}
                    onChange={event =>
                      setDated(
                        dated.map(row =>
                          row.id === item.id
                            ? { ...row, date: event.target.value }
                            : row,
                        ),
                      )
                    }
                    required
                  />
                </Cell>
                <Cell>
                  <input
                    aria-label={t('One-off amount {{row}}', { row: index + 1 })}
                    style={fieldStyle}
                    inputMode="decimal"
                    value={item.amount}
                    onChange={event =>
                      setDated(
                        dated.map(row =>
                          row.id === item.id
                            ? { ...row, amount: event.target.value }
                            : row,
                        ),
                      )
                    }
                    required
                  />
                </Cell>
                <Cell>
                  <input
                    aria-label={t('One-off note {{row}}', { row: index + 1 })}
                    style={fieldStyle}
                    value={item.notes}
                    onChange={event =>
                      setDated(
                        dated.map(row =>
                          row.id === item.id
                            ? { ...row, notes: event.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                </Cell>
                <Cell>
                  <Action
                    onPress={() =>
                      setDated(dated.filter(row => row.id !== item.id))
                    }
                  >
                    <Trans>Remove expense</Trans>
                  </Action>
                </Cell>
              </tr>
            ))}
          </DataTable>
          <p>
            <Button
              onPress={() =>
                setDated([
                  ...dated,
                  {
                    id: newId(),
                    date: asOf.startsWith(String(year))
                      ? asOf
                      : `${year}-01-01`,
                    amount: '',
                    notes: '',
                  },
                ])
              }
            >
              <Trans>Add one-off expense</Trans>
            </Button>
          </p>
          <Field label={t('Plan notes')}>
            <textarea
              style={fieldStyle}
              value={notes}
              onChange={event => setNotes(event.target.value)}
              rows={2}
            />
          </Field>
          <p>
            <Button
              type="submit"
              variant="primary"
              isDisabled={!categoryId || !amount}
            >
              {record ? t('Save changes') : t('Save annual plan')}
            </Button>
          </p>
        </fieldset>
      </form>
    </CfmDialog>
  );
}

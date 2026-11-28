import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { theme } from '@actual-app/components/theme';
import {
  getAnnualPlanSeries,
  getCfmRecords,
} from '@actual-app/core/shared/cfm';
import { integerToCurrency } from '@actual-app/core/shared/util';
import type { CfmState } from '@actual-app/core/types/models/cfm';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { Choice } from './ui';

export function CfmAnnualChart({
  state,
  year,
  asOf,
  categoryId,
  onCategoryChange,
  chartHeight = 260,
}: {
  state: CfmState;
  year: number;
  asOf: string;
  categoryId?: string;
  onCategoryChange?: (value: string) => void;
  chartHeight?: number;
}) {
  const { t } = useTranslation();
  const [localCategory, setLocalCategory] = useState('');
  const plans = getCfmRecords(state.records, 'annual-plan').filter(
    record => record.data.year === year,
  );
  const selected = categoryId ?? localCategory;
  const value = plans.some(record => record.data.categoryId === selected)
    ? selected
    : '';
  if (!Number.isInteger(year) || year < 1000 || year > 9998) {
    return (
      <p>
        <Trans>Choose a valid plan year.</Trans>
      </p>
    );
  }
  const data = getAnnualPlanSeries(
    plans.map(record => record.data),
    state.transactions,
    year,
    asOf,
    value,
  );
  return (
    <div className="non-draggable-area" style={{ width: '100%', minWidth: 0 }}>
      <Choice
        label={t('Chart category')}
        value={value}
        onChange={value => {
          setLocalCategory(value);
          onCategoryChange?.(value);
        }}
        options={[
          ['', t('All planned categories')],
          ...plans.map(
            record =>
              [
                record.data.categoryId,
                state.categories.find(
                  category => category.id === record.data.categoryId,
                )?.name ?? record.data.categoryId,
              ] satisfies [string, string],
          ),
        ]}
      />
      <p style={{ fontSize: 12, color: theme.pageTextLight }}>
        {t(
          'Cumulative annual spending through {{date}}. Future months show the expected plan only.',
          { date: asOf },
        )}
      </p>
      {!plans.length ? (
        <p>
          <Trans>
            Add an annual plan to compare expected and actual spending.
          </Trans>
        </p>
      ) : (
        <div
          role="img"
          aria-label={t('Cumulative expected versus actual annual spending')}
          style={{ height: chartHeight, width: '100%' }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={data}
              margin={{ top: 12, right: 20, bottom: 0, left: 15 }}
            >
              <CartesianGrid stroke={theme.tableBorder} strokeDasharray="3 3" />
              <XAxis
                dataKey="month"
                tickFormatter={value =>
                  new Date(`${String(value)}-01T00:00:00Z`).toLocaleDateString(
                    undefined,
                    { month: 'short', timeZone: 'UTC' },
                  )
                }
                tick={{ fill: theme.pageText }}
              />
              <YAxis
                tickFormatter={value => integerToCurrency(Number(value))}
                tick={{ fill: theme.pageText }}
                width={85}
              />
              <Tooltip
                formatter={value => integerToCurrency(Number(value))}
                contentStyle={{
                  background: theme.tableBackground,
                  color: theme.pageText,
                  borderColor: theme.tableBorder,
                }}
              />
              <Legend />
              <Line
                name={t('Expected')}
                dataKey="expected"
                type="linear"
                stroke={theme.reportsBlue}
                strokeWidth={2}
                strokeDasharray="6 3"
                dot={false}
                isAnimationActive={false}
              />
              <Line
                name={t('Actual')}
                dataKey="actual"
                type="linear"
                stroke={theme.reportsRed}
                strokeWidth={2}
                dot={{ r: 2 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

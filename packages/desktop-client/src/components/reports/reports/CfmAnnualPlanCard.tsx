import { Trans, useTranslation } from 'react-i18next';

import type { CfmAnnualPlanWidget } from '@actual-app/core/types/models';

import { CfmAnnualChart } from '#components/cfm/CfmAnnualChart';
import { cfmErrorMessage, Field, fieldStyle, today } from '#components/cfm/ui';
import { ReportCard } from '#components/reports/ReportCard';
import { useCfmState } from '#hooks/useCfmState';

export function CfmAnnualPlanCard({
  widgetId,
  isEditing,
  meta,
  onMetaChange,
}: {
  widgetId: string;
  isEditing?: boolean;
  meta: CfmAnnualPlanWidget['meta'];
  onMetaChange: (meta: CfmAnnualPlanWidget['meta']) => void;
}) {
  const { t } = useTranslation();
  const { data: state, error } = useCfmState();
  const year = meta?.year ?? Number(today().slice(0, 4));
  return (
    <ReportCard widgetId={widgetId} isEditing={isEditing} disableClick>
      <div
        style={{
          padding: 20,
          width: '100%',
          height: '100%',
          boxSizing: 'border-box',
          overflow: 'auto',
        }}
      >
        <h3 style={{ marginTop: 0 }}>
          <Trans>Annual plan vs actual</Trans>
        </h3>
        <div className="non-draggable-area">
          <Field label={t('Chart year')}>
            <input
              style={fieldStyle}
              type="number"
              min={1000}
              max={9998}
              value={year}
              onChange={event =>
                onMetaChange({ ...meta, year: Number(event.target.value) })
              }
            />
          </Field>
        </div>
        {error ? (
          <p role="alert">{t(cfmErrorMessage(error))}</p>
        ) : state ? (
          <CfmAnnualChart
            chartHeight={200}
            state={state}
            year={year}
            asOf={today()}
            categoryId={meta?.categoryId ?? ''}
            onCategoryChange={categoryId =>
              onMetaChange({ ...meta, year, categoryId })
            }
          />
        ) : (
          <p>
            <Trans>Loading annual plan…</Trans>
          </p>
        )}
      </div>
    </ReportCard>
  );
}

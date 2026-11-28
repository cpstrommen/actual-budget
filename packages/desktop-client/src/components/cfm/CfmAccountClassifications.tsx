import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import {
  getAccountClassification,
  getCfmRecords,
  validateCfmClassification,
} from '@actual-app/core/shared/cfm';
import type {
  CfmAccountClassification,
  CfmAccountKind,
  CfmRecord,
  CfmState,
} from '@actual-app/core/types/models/cfm';

import { Cell, DataTable, fieldStyle, newId, Panel } from './ui';

export type SaveClassifications = (
  records: CfmRecord<CfmAccountClassification>[],
  requestId: string,
) => Promise<boolean>;
type Props = {
  state: CfmState;
  asOf: string;
  busy: boolean;
  saveAll: SaveClassifications;
  onError: (error: unknown) => void;
};
type Draft = {
  data: CfmAccountClassification;
  baseline: CfmRecord<CfmAccountClassification>[];
};

export function CfmAccountClassifications({
  state,
  asOf,
  busy,
  saveAll,
  onError,
}: Props) {
  const { t } = useTranslation();
  const records = getCfmRecords(state.records, 'classification');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [requestId, setRequestId] = useState(newId);
  const count = Object.keys(drafts).length;
  async function submit() {
    try {
      const changes = Object.values(drafts).map(({ data, baseline }) => {
        validateCfmClassification(data);
        const old = baseline.find(
          record =>
            record.data.accountId === data.accountId &&
            record.data.effectiveDate === data.effectiveDate,
        );
        return {
          id:
            old?.id ?? `classification:${data.accountId}:${data.effectiveDate}`,
          kind: 'classification' as const,
          data,
          updatedAt: old?.updatedAt ?? '2000-01-01T00:00:00.000Z',
        };
      });
      if (changes.length && (await saveAll(changes, requestId))) {
        setDrafts({});
        setRequestId(newId());
      }
    } catch (error) {
      onError(error);
    }
  }
  const saveButton = (
    <Button
      variant="primary"
      isDisabled={busy || count === 0}
      onPress={() => void submit()}
    >
      <Trans>Save all classifications</Trans>
    </Button>
  );
  return (
    <Panel title={t('Account classification')} actions={saveButton}>
      <p>
        <Trans>
          Edit the account rows, then save all your changes together. Effective
          dates preserve earlier classifications. Budget participation is
          managed separately in account settings.
        </Trans>
      </p>
      {count > 0 && (
        <output
          aria-live="polite"
          style={{ display: 'block', marginBottom: 12 }}
        >
          {t('Unsaved account changes: {{count}}', { count })}
        </output>
      )}
      <DataTable
        headers={[
          t('Account'),
          t('Classification'),
          t('Effective date'),
          t('Available liquidity'),
          t('Restricted funds'),
          t('Liability term'),
          t('Payment account'),
          t('Payment day'),
          t('Statement day'),
        ]}
      >
        {state.accounts.map(account => {
          const current = getAccountClassification(
            records.map(record => record.data),
            account.id,
            asOf,
          );
          const initial: CfmAccountClassification = {
            ...current,
            accountId: account.id,
            kind: current?.kind ?? (account.offbudget ? 'asset' : 'cash'),
            currency: state.currency,
            isLiquid: current?.isLiquid ?? false,
            effectiveDate: asOf,
          };
          const entry = drafts[account.id];
          return (
            <ClassificationRow
              key={account.id}
              state={state}
              busy={busy}
              account={account}
              current={current}
              draft={entry?.data ?? initial}
              selected={Boolean(current || entry)}
              patch={value => {
                setDrafts(previous => ({
                  ...previous,
                  [account.id]: {
                    baseline: previous[account.id]?.baseline ?? records,
                    data: {
                      ...(previous[account.id]?.data ?? initial),
                      ...value,
                    },
                  },
                }));
                setRequestId(newId());
              }}
            />
          );
        })}
      </DataTable>
      <p>{saveButton}</p>
    </Panel>
  );
}

function ClassificationRow({
  state,
  busy,
  account,
  current,
  draft,
  patch,
  selected,
}: {
  state: CfmState;
  busy: boolean;
  account: CfmState['accounts'][number];
  current?: CfmAccountClassification;
  draft: CfmAccountClassification;
  patch: (value: Partial<CfmAccountClassification>) => void;
  selected: boolean;
}) {
  const { t } = useTranslation();
  const kinds: [CfmAccountKind, string][] = [
    ['cash', t('Cash')],
    ['investment', t('Equity / investment')],
    ['asset', t('Other asset')],
    ['credit-card', t('Credit card')],
    ['loan', t('Loan')],
    ['receivable', t('Receivable')],
    ['payable', t('Payable')],
  ];
  const label = (text: string) => `${account.name}: ${text}`;
  const inputStyle = { ...fieldStyle, minWidth: 110 };
  return (
    <tr>
      <Cell>
        {account.name}
        {account.closed ? ` (${t('Closed')})` : ''}
        {!current && (
          <div>
            <Trans>Unclassified</Trans>
          </div>
        )}
      </Cell>
      <Cell>
        <select
          aria-label={label(t('Classification'))}
          style={inputStyle}
          value={selected ? draft.kind : ''}
          disabled={busy}
          onChange={event => {
            const kind = kinds.find(([key]) => key === event.target.value)?.[0];
            if (kind) {
              patch({
                kind,
                isLiquid:
                  (kind === 'cash' || kind === 'investment') && draft.isLiquid,
              });
            }
          }}
        >
          {!selected && (
            <option value="">
              <Trans>Select classification</Trans>
            </option>
          )}
          {kinds.map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </Cell>
      <Cell>
        <input
          aria-label={label(t('Effective date'))}
          style={inputStyle}
          type="date"
          value={draft.effectiveDate}
          disabled={busy}
          onChange={event => patch({ effectiveDate: event.target.value })}
        />
      </Cell>
      <Cell>
        <input
          aria-label={label(t('Available liquidity'))}
          type="checkbox"
          checked={draft.isLiquid}
          disabled={busy || !['cash', 'investment'].includes(draft.kind)}
          onChange={event => patch({ isLiquid: event.target.checked })}
        />
      </Cell>
      <Cell>
        <input
          aria-label={label(t('Restricted funds'))}
          type="checkbox"
          checked={draft.restricted ?? false}
          disabled={busy}
          onChange={event => patch({ restricted: event.target.checked })}
        />
      </Cell>
      <Cell>
        <select
          aria-label={label(t('Liability term'))}
          style={inputStyle}
          value={draft.liabilityTerm ?? 'current'}
          disabled={busy}
          onChange={event =>
            patch({
              liabilityTerm:
                event.target.value === 'long-term' ? 'long-term' : 'current',
            })
          }
        >
          <option value="current">
            <Trans>Current</Trans>
          </option>
          <option value="long-term">{t('Long-term')}</option>
        </select>
      </Cell>
      <Cell>
        <select
          aria-label={label(t('Payment account'))}
          style={inputStyle}
          value={draft.paymentAccountId ?? ''}
          disabled={busy}
          onChange={event =>
            patch({ paymentAccountId: event.target.value || undefined })
          }
        >
          <option value="">
            <Trans>None</Trans>
          </option>
          {state.accounts
            .filter(item => !item.closed && item.id !== account.id)
            .map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </select>
      </Cell>
      {(['paymentDay', 'statementDay'] as const).map(key => (
        <Cell key={key}>
          <input
            aria-label={label(
              key === 'paymentDay' ? t('Payment day') : t('Statement day'),
            )}
            style={{ ...fieldStyle, minWidth: 65 }}
            type="number"
            min={1}
            max={31}
            value={draft[key] ?? ''}
            disabled={busy}
            onChange={event =>
              patch({
                [key]: event.target.value
                  ? Number(event.target.value)
                  : undefined,
              })
            }
          />
        </Cell>
      ))}
    </tr>
  );
}

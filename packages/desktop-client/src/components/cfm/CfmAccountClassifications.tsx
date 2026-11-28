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

import { Cell, DataTable, fieldStyle, Panel } from './ui';
import type { SaveRecord } from './ui';

type Props = {
  state: CfmState;
  asOf: string;
  busy: boolean;
  save: SaveRecord;
  onError: (error: unknown) => void;
};

export function CfmAccountClassifications(props: Props) {
  const { t } = useTranslation();
  const records = getCfmRecords(props.state.records, 'classification');
  return (
    <Panel title={t('Account classification')}>
      <p>
        <Trans>
          Edit each account's classification and liquidity or payment properties
          here. A new effective date preserves the earlier classification.
          Budget participation is managed separately in the account settings.
        </Trans>
      </p>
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
          t('Actions'),
        ]}
      >
        {props.state.accounts.map(account => {
          const current = getAccountClassification(
            records.map(record => record.data),
            account.id,
            props.asOf,
          );
          const latest = records.find(record => record.data === current);
          return (
            <ClassificationRow
              key={`${account.id}:${latest?.updatedAt}:${props.asOf}`}
              {...props}
              account={account}
              records={records}
              current={current}
            />
          );
        })}
      </DataTable>
    </Panel>
  );
}

function ClassificationRow({
  state,
  asOf,
  busy,
  save,
  onError,
  account,
  records,
  current,
}: Props & {
  account: CfmState['accounts'][number];
  records: CfmRecord<CfmAccountClassification>[];
  current?: CfmAccountClassification;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<CfmAccountClassification>({
    ...current,
    accountId: account.id,
    kind: current?.kind ?? (account.offbudget ? 'asset' : 'cash'),
    currency: state.currency,
    isLiquid: current?.isLiquid ?? !account.offbudget,
    effectiveDate: asOf,
  });
  function patch(value: Partial<CfmAccountClassification>) {
    setDraft({ ...draft, ...value });
  }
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
  async function submit() {
    try {
      validateCfmClassification(draft);
      const existing = records.find(
        record =>
          record.data.accountId === account.id &&
          record.data.effectiveDate === draft.effectiveDate,
      );
      await save('classification', draft, existing?.id, existing?.updatedAt);
    } catch (error) {
      onError(error);
    }
  }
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
          value={draft.kind}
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
      <Cell>
        <Button
          isDisabled={busy || !draft.effectiveDate}
          onPress={() => void submit()}
        >
          <Trans>Save classification</Trans>
        </Button>
      </Cell>
    </tr>
  );
}

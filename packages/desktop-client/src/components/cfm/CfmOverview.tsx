import { Fragment, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import {
  buildBalanceSheet,
  getAccountBalances,
  getCfmRecords,
} from '@actual-app/core/shared/cfm';
import type {
  CfmAccountKind,
  CfmState,
} from '@actual-app/core/types/models/cfm';

import { isClassification } from './records';
import {
  Cell,
  Choice,
  DataTable,
  Field,
  fieldStyle,
  gridStyle,
  Metric,
  Money,
  newId,
  Panel,
  parseMoney,
  today,
} from './ui';
import type { SaveRecord } from './ui';

type Props = {
  mode: 'summary' | 'accounts';
  state: CfmState;
  asOf: string;
  save: SaveRecord;
  busy: boolean;
  onError: (error: unknown) => void;
  initialAccountId?: string;
  setBalance: (input: {
    accountId: string;
    targetBalance: number;
    date: string;
    reason: string;
    requestId: string;
    expectedBalance?: number;
  }) => Promise<boolean>;
};

export function CfmOverview({
  mode,
  state,
  asOf,
  busy,
  onError,
  setBalance,
  initialAccountId,
}: Props) {
  const { t } = useTranslation();
  const [balanceAccountId, setBalanceAccountId] = useState(
    initialAccountId || '',
  );
  const [target, setTarget] = useState('');
  const [balanceDate, setBalanceDate] = useState(today());
  const [reason, setReason] = useState('');
  const [requestId, setRequestId] = useState(newId);
  const previewBalance = balanceDate
    ? getAccountBalances(state.transactions, balanceDate)[balanceAccountId] || 0
    : 0;
  let proposedAdjustment: number | undefined;
  try {
    if (target) proposedAdjustment = parseMoney(target) - previewBalance;
  } catch {
    /* Incomplete input remains editable. */
  }
  const classifications = state.records
    .filter(isClassification)
    .map(record => record.data);
  const sheet = buildBalanceSheet({
    assets: getCfmRecords(state.records, 'asset').map(item => item.data),
    accounts: state.accounts,
    transactions: state.transactions,
    classifications,
    asOf,
    currency: state.currency,
  });
  const kinds: Array<[CfmAccountKind, string]> = [
    ['cash', t('Cash')],
    ['investment', t('Equity / investment')],
    ['asset', t('Other asset')],
    ['credit-card', t('Credit card')],
    ['loan', t('Loan')],
    ['receivable', t('Receivable')],
    ['payable', t('Payable')],
  ];
  const names = new Map(kinds);
  const manualAccounts: Array<[string, string]> = [
    ['', t('Select manual off-budget account')],
    ...state.accounts
      .filter(
        account =>
          account.offbudget &&
          !account.closed &&
          !account.bank &&
          !account.account_sync_source,
      )
      .map(account => [account.id, account.name] satisfies [string, string]),
  ];
  async function adjust() {
    try {
      if (
        await setBalance({
          accountId: balanceAccountId,
          targetBalance: parseMoney(target),
          date: balanceDate,
          reason,
          requestId,
          expectedBalance: previewBalance,
        })
      ) {
        setTarget('');
        setRequestId(newId());
      }
    } catch (error) {
      onError(error);
    }
  }
  return (
    <>
      {mode === 'summary' && (
        <>
          <div style={{ ...gridStyle, marginBottom: 18 }}>
            <Metric label={t('Total assets')} amount={sheet.totalAssets} />
            <Metric
              label={t('Total liabilities')}
              amount={sheet.totalLiabilities}
            />
            <Metric label={t('Net equity')} amount={sheet.netEquity} />
            <Metric label={t('Eligible liquidity')} amount={sheet.liquidity} />
          </div>
          <Panel title={t('Balance sheet')}>
            <p>
              <Trans>
                Assets, liabilities, and residual net equity at the selected
                date. Investments are distinct from available cash.
              </Trans>
            </p>
            {!!sheet.warnings.length && (
              <details>
                <summary>
                  {t('Review {{count}} account notices', {
                    count: sheet.warnings.length,
                  })}
                </summary>
                {sheet.warnings.map(warning => (
                  <p key={warning} role="note">
                    {t(warning)}
                  </p>
                ))}
              </details>
            )}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  'repeat(auto-fit,minmax(min(100%,320px),1fr))',
                gap: 24,
              }}
            >
              {([false, true] as const).map(liabilities => (
                <div key={String(liabilities)}>
                  <h3>
                    {liabilities
                      ? t('Liabilities and net equity')
                      : t('Assets')}
                  </h3>
                  <DataTable
                    headers={[
                      t('Account'),
                      t('Classification'),
                      t('Signed balance'),
                    ]}
                  >
                    {(liabilities
                      ? [
                          ['current-liabilities', t('Current liabilities')],
                          ['long-term-liabilities', t('Long-term liabilities')],
                        ]
                      : [
                          ['liquidity', t('Liquidity')],
                          ['equities', t('Equities / investments')],
                          ['other-assets', t('Other assets')],
                        ]
                    ).map(([group, label]) => (
                      <Fragment key={group}>
                        <tr>
                          <th
                            colSpan={3}
                            scope="colgroup"
                            style={{ textAlign: 'left', padding: 8 }}
                          >
                            {label}
                          </th>
                        </tr>
                        {sheet.rows
                          .filter(row => row.group === group)
                          .map(row => (
                            <tr key={row.accountId}>
                              <Cell>{row.name}</Cell>
                              <Cell>
                                {row.kind === 'unclassified'
                                  ? t('Unclassified')
                                  : names.get(row.kind)}
                              </Cell>
                              <Cell right>
                                <Money amount={row.balance} />
                                {row.warnings.map(warning => (
                                  <div key={warning}>{t(warning)}</div>
                                ))}
                              </Cell>
                            </tr>
                          ))}
                      </Fragment>
                    ))}
                    <tr>
                      <Cell>
                        {liabilities
                          ? t('Total liabilities')
                          : t('Total assets')}
                      </Cell>
                      <Cell />
                      <Cell right>
                        <Money
                          amount={
                            liabilities
                              ? -sheet.totalLiabilities
                              : sheet.totalAssets
                          }
                        />
                      </Cell>
                    </tr>
                    {liabilities && (
                      <tr>
                        <Cell>
                          <Trans>Net equity</Trans>
                        </Cell>
                        <Cell />
                        <Cell right>
                          <Money amount={sheet.netEquity} />
                        </Cell>
                      </tr>
                    )}
                  </DataTable>
                </div>
              ))}
            </div>
          </Panel>
        </>
      )}
      {mode === 'accounts' && (
        <Panel title={t('Set balance')}>
          <p>
            <Trans>Ledger balance at effective date:</Trans>{' '}
            <Money amount={previewBalance} />
            {proposedAdjustment !== undefined && (
              <>
                {' '}
                · <Trans>Proposed adjustment:</Trans>{' '}
                <Money amount={proposedAdjustment} />
              </>
            )}
          </p>
          <p>
            <Trans>
              Enter a signed target balance for a manual off-budget account. A
              dated adjustment records the difference without rewriting history
              or reconciling unrelated transactions.
            </Trans>
          </p>
          <form
            onSubmit={event => {
              event.preventDefault();
              void adjust();
            }}
          >
            <fieldset
              disabled={busy}
              style={{ border: 0, padding: 0, margin: 0 }}
            >
              <div style={gridStyle}>
                <Choice
                  label={t('Manual account')}
                  value={balanceAccountId}
                  onChange={setBalanceAccountId}
                  options={manualAccounts}
                  required
                />
                <Field label={t('Target balance')}>
                  <input
                    style={fieldStyle}
                    inputMode="decimal"
                    value={target}
                    onChange={event => setTarget(event.target.value)}
                    required
                  />
                </Field>
                <Field label={t('Effective date')}>
                  <input
                    style={fieldStyle}
                    type="date"
                    value={balanceDate}
                    onChange={event => setBalanceDate(event.target.value)}
                    required
                  />
                </Field>
                <Field label={t('Reason')}>
                  <input
                    style={fieldStyle}
                    value={reason}
                    onChange={event => setReason(event.target.value)}
                  />
                </Field>
              </div>
              <p>
                <Button
                  type="submit"
                  variant="primary"
                  isDisabled={!balanceAccountId || !target}
                >
                  <Trans>Record balance adjustment</Trans>
                </Button>
              </p>
            </fieldset>
          </form>
        </Panel>
      )}
    </>
  );
}

import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { CSSProperties } from '@actual-app/components/styles';
import { send } from '@actual-app/core/platform/client/connection';
import { getAssetDisplayBalance } from '@actual-app/core/shared/cfm';
import type { CfmAssetAccountValue } from '@actual-app/core/types/models/cfm';
import { useQuery } from '@tanstack/react-query';

import { accountQueries } from '#accounts';
import { CellValueText } from '#components/spreadsheet/CellValue';
import { useSheetName } from '#hooks/useSheetName';
import { useSheetValue } from '#hooks/useSheetValue';
import type { Binding, SheetFields } from '#spreadsheet';
import * as bindings from '#spreadsheet/bindings';

const Context = createContext<{ asOf: string; values: CfmAssetAccountValue[] }>(
  { asOf: '', values: [] },
);

export function AssetBalanceProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery({
    queryKey: accountQueries.assetValues(),
    queryFn: () => send('cfm-get-asset-account-values', {}),
    refetchInterval: 60000,
    staleTime: 30000,
  });
  return <Context value={data ?? { asOf: '', values: [] }}>{children}</Context>;
}

export function useAssetDisplayBalance(
  bindingName: string,
  ledgerBalance: number | null,
) {
  const { t } = useTranslation();
  const { values, asOf } = useContext(Context);
  const account = values.find(
    item => bindings.accountBalance(item.accountId).name === bindingName,
  );
  let scope:
    | { accountId?: string; offbudget?: boolean; groupId?: string }
    | undefined;
  if (account) {
    scope = { accountId: account.accountId };
  } else if (
    bindingName === bindings.allAccountBalance().name ||
    bindingName === bindings.offBudgetAccountBalance().name
  ) {
    scope = {};
  } else {
    const group = values.find(
      item =>
        item.groupId &&
        bindings.accountGroupBalance(item.groupId, true).name === bindingName,
    );
    if (group?.groupId) scope = { groupId: group.groupId };
  }
  return {
    value: scope
      ? getAssetDisplayBalance(values, ledgerBalance, scope)
      : ledgerBalance,
    title:
      scope && values.length
        ? t(
            'Includes modeled asset values as of {{date}}. Ledger postings follow the asset posting schedule.',
            { date: asOf },
          )
        : undefined,
  };
}

export function AssetBalance<FieldName extends SheetFields<'account'>>({
  binding,
  style,
  testId,
}: {
  binding: Binding<'account', FieldName>;
  style?: CSSProperties;
  testId?: string;
}) {
  const ledger = useSheetValue(binding);
  const { fullSheetName } = useSheetName(binding);
  const display = useAssetDisplayBalance(
    typeof binding === 'string' ? binding : binding.name,
    typeof ledger === 'number' ? ledger : null,
  );
  return (
    <CellValueText<'account', 'balance'>
      name={fullSheetName}
      value={display.value}
      type="financial"
      title={display.title}
      style={style}
      data-testid={testId ?? fullSheetName}
    />
  );
}

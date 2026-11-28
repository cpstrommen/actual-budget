import type { CSSProperties } from '@actual-app/components/styles';

import { AssetBalance } from '#components/sidebar/AssetBalanceProvider';
import type { Binding, SheetFields } from '#spreadsheet';

type SidebarBalanceProps<FieldName extends SheetFields<'account'>> = {
  binding: Binding<'account', FieldName>;
  style?: CSSProperties;
  testId?: string;
};

export function SidebarBalance<FieldName extends SheetFields<'account'>>({
  binding,
  style,
  testId,
}: SidebarBalanceProps<FieldName>) {
  return (
    <AssetBalance
      binding={binding}
      testId={testId}
      style={{ textAlign: 'right', ...style }}
    />
  );
}

import type { ComponentProps } from 'react';
import { Trans } from 'react-i18next';

import { Link } from '#components/common/Link';

import { CfmAccountClassifications } from './CfmAccountClassifications';
import type { SaveClassifications } from './CfmAccountClassifications';
import { CfmOverview } from './CfmOverview';

type Props = Omit<ComponentProps<typeof CfmOverview>, 'mode'> & {
  saveAll: SaveClassifications;
};
export function CfmAccounts({ saveAll, ...props }: Props) {
  return (
    <>
      <CfmOverview {...props} mode="accounts" />
      <p>
        <Link variant="internal" to="/balances/assets">
          <Trans>Add an asset and its tracking account</Trans>
        </Link>
      </p>
      <CfmAccountClassifications
        state={props.state}
        asOf={props.asOf}
        busy={props.busy}
        saveAll={saveAll}
        onError={props.onError}
      />
    </>
  );
}

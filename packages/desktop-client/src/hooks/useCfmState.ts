import { useEffect } from 'react';

import { listen, send } from '@actual-app/core/platform/client/connection';
import { useQuery, useQueryClient } from '@tanstack/react-query';

export function useCfmState() {
  const client = useQueryClient();
  useEffect(
    () =>
      listen('sync-event', event => {
        if (event.type === 'applied' || event.type === 'success') {
          void client.invalidateQueries({ queryKey: ['cfm-state'] });
        }
      }),
    [client],
  );
  return useQuery({
    queryKey: ['cfm-state'],
    queryFn: () => send('cfm-get-state'),
    staleTime: 0,
  });
}

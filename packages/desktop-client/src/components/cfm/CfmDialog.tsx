import type { ReactNode } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Trans } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';

export function CfmDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      onOpenChange={open => {
        if (!open) close();
      }}
      isDismissable
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        background: 'rgba(0,0,0,.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <Modal
        style={{
          width: 'min(850px,100%)',
          maxHeight: '90vh',
          overflow: 'auto',
          borderRadius: 8,
          background: theme.tableBackground,
          color: theme.pageText,
          padding: 24,
        }}
      >
        <Dialog>
          <Heading slot="title" style={{ fontSize: 20, marginTop: 0 }}>
            {title}
          </Heading>
          {children}
          <p>
            <Button onPress={close}>
              <Trans>Close</Trans>
            </Button>
          </p>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

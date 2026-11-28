import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Trans } from 'react-i18next';

import { Button } from '@actual-app/components/button';
import { theme } from '@actual-app/components/theme';

export function CfmDialog({
  title,
  close,
  children,
  busy = false,
  error,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  busy?: boolean;
  error?: string;
}) {
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) {
      errorRef.current?.scrollIntoView({ block: 'nearest' });
      errorRef.current?.focus({ preventScroll: true });
    }
  }, [error]);
  return (
    <ModalOverlay
      isOpen
      onOpenChange={open => {
        if (!open && !busy) close();
      }}
      isDismissable={!busy}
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
          {error && (
            <p
              ref={errorRef}
              tabIndex={-1}
              role="alert"
              style={{ color: theme.errorText }}
            >
              {error}
            </p>
          )}
          {children}
          <p>
            <Button onPress={close} isDisabled={busy}>
              <Trans>Close</Trans>
            </Button>
          </p>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

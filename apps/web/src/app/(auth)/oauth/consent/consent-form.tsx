'use client';

import { useState, useSyncExternalStore } from 'react';
import { Button, Container, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { pagesOAuthClient } from '@/lib/auth/pages-oauth-browser';
import { useNotification } from '@/lib/hooks/use-notification';

const unsubscribe = () => undefined;
const subscribeToHydration = () => unsubscribe;

export function ConsentForm({ clientName, email, query }: { clientName: string; email: string; query: string }) {
  const { showError } = useNotification();
  const [pending, setPending] = useState<boolean | null>(null);
  // The rendered buttons need their client handlers before they can accept a decision.
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false
  );
  const disabled = !ready || pending !== null;

  async function submit(accept: boolean) {
    setPending(accept);
    try {
      const result = await pagesOAuthClient.oauth2.consent({ accept, oauth_query: query });
      if (result.error || !result.data?.url) {
        showError(result.error?.message ?? 'Could not complete authorization.');
        return;
      }
      globalThis.location.assign(result.data.url);
    } catch (error) {
      showError(error instanceof Error ? error.message : 'Could not complete authorization.');
    } finally {
      setPending(null);
    }
  }

  return (
    <Container size="sm" py="xl">
      <Paper withBorder p="xl">
        <Stack>
          <Title order={1} size="h2">
            Authorize Pages access
          </Title>
          <Text>
            <strong>{clientName}</strong> wants to read the Thoth pages available to {email}.
          </Text>
          <Text>This includes page text, properties and revision history.</Text>
          <Group>
            <Button onClick={() => void submit(true)} loading={pending === true} disabled={disabled}>
              Allow read access
            </Button>
            <Button
              onClick={() => void submit(false)}
              variant="default"
              loading={pending === false}
              disabled={disabled}
            >
              Deny
            </Button>
          </Group>
        </Stack>
      </Paper>
    </Container>
  );
}

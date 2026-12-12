'use client';

import { useEffect, useState } from 'react';
import {
  Anchor,
  Button,
  Center,
  Container,
  Loader,
  Paper,
  PasswordInput,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { zod4Resolver } from 'mantine-form-zod-resolver';
import { z } from 'zod';
import type { GetAuthConfigResponse } from '@/types/api';
import { apiClient } from '@/lib/api/client';
import { authClient } from '@/lib/auth/client';
import { pagesOAuthClient } from '@/lib/auth/pages-oauth-browser';
import { useNotification } from '@/lib/hooks/use-notification';

const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export function LoginClientPage({ oauthQuery }: { oauthQuery?: string }) {
  const client = oauthQuery ? pagesOAuthClient : authClient;
  const { showError } = useNotification();
  const [authMode, setAuthMode] = useState<GetAuthConfigResponse['authMode'] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isOidcLoading, setIsOidcLoading] = useState(false);

  const form = useForm<LoginFormValues>({
    mode: 'uncontrolled',
    initialValues: {
      email: '',
      password: '',
    },
    validate: zod4Resolver(loginSchema),
  });

  useEffect(() => {
    const fetchAuthConfig = async () => {
      try {
        const response = await apiClient.get<GetAuthConfigResponse>('/config');
        setAuthMode(response.data.authMode);
      } catch {
        // Default to credentials if we can't fetch config
        setAuthMode('credentials');
      }
    };

    fetchAuthConfig();
  }, []);

  const handleCredentialsLogin = async (values: LoginFormValues) => {
    setIsLoading(true);
    try {
      const result = await client.signIn.email({
        email: values.email,
        password: values.password,
      });

      if (result.error) {
        showError(result.error.message ?? 'Failed to sign in');
        return;
      }

      // A full navigation (rather than `router.push`) is used here so the root layout's
      // server-side session check runs fresh for the very first authenticated request. Next.js
      // reuses the client-side Router Cache for shared layout segments across soft navigations,
      // so a `router.push` right after sign-in can render the authenticated shell using the
      // stale (unauthenticated) layout instance that was cached while on this `/login` page.
      globalThis.location.assign(oauthQuery && result.data.url ? result.data.url : '/pages');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to sign in';
      showError(errorMessage);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOidcLogin = async () => {
    setIsOidcLoading(true);
    try {
      await client.signIn.social({
        provider: 'oidc',
        callbackURL: `${globalThis.location.origin}/pages`,
      });
    } catch (error) {
      console.error('OIDC sign-in failed:', error);
      setIsOidcLoading(false);
    }
  };

  if (authMode === null) {
    return (
      <Center style={{ minHeight: '100vh' }}>
        <Loader />
      </Center>
    );
  }

  return (
    <Center style={{ minHeight: '100vh' }}>
      <Container size="xs" w="100%">
        <Paper shadow="md" p="xl" radius="md" withBorder>
          <Stack gap="lg">
            <div style={{ textAlign: 'center' }}>
              <Title order={2} c="var(--mantine-color-blue-6)">
                Welcome to Thoth
              </Title>
              <Text c="dimmed" size="sm" mt="xs">
                Sign in to access your account
              </Text>
            </div>

            {authMode === 'credentials' && (
              <>
                <form onSubmit={form.onSubmit(handleCredentialsLogin)}>
                  <Stack gap="md">
                    <TextInput
                      label="Email"
                      placeholder="your@email.com"
                      key={form.key('email')}
                      {...form.getInputProps('email')}
                    />
                    <PasswordInput
                      label="Password"
                      placeholder="Your password"
                      key={form.key('password')}
                      {...form.getInputProps('password')}
                    />
                    <Button type="submit" fullWidth loading={isLoading}>
                      Sign In
                    </Button>
                  </Stack>
                </form>

                <Text c="dimmed" size="sm" ta="center">
                  Don&apos;t have an account?{' '}
                  <Anchor href={oauthQuery ? `/signup?${oauthQuery}` : '/signup'} size="sm">
                    Sign up
                  </Anchor>
                </Text>
              </>
            )}

            {authMode === 'oidc' && (
              <Button fullWidth onClick={handleOidcLogin} loading={isOidcLoading}>
                Sign In
              </Button>
            )}
          </Stack>
        </Paper>
      </Container>
    </Center>
  );
}

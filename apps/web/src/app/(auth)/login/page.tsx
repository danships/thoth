import type { Metadata } from 'next';
import { withGuestPage } from '@/lib/auth/with-auth-page';
import { getSignedPagesOAuthQuery, type OAuthSearchParameters } from '@/lib/auth/pages-oauth-query';
import { LoginClientPage } from './login-client';

export const metadata: Metadata = { title: 'Login' };

const GuestLoginPage = withGuestPage(() => <LoginClientPage />);

export default async function LoginPage({ searchParams }: { searchParams: Promise<OAuthSearchParameters> }) {
  const oauthQuery = await getSignedPagesOAuthQuery(await searchParams);
  return oauthQuery ? <LoginClientPage oauthQuery={oauthQuery.toString()} /> : <GuestLoginPage />;
}

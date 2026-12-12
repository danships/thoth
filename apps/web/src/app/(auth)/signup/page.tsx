import type { Metadata } from 'next';
import { withGuestPage } from '@/lib/auth/with-auth-page';
import { getSignedPagesOAuthQuery, type OAuthSearchParameters } from '@/lib/auth/pages-oauth-query';
import { SignupClientPage } from './signup-client';

export const metadata: Metadata = { title: 'Sign up' };

const GuestSignupPage = withGuestPage(() => <SignupClientPage />);

export default async function SignupPage({ searchParams }: { searchParams: Promise<OAuthSearchParameters> }) {
  const oauthQuery = await getSignedPagesOAuthQuery(await searchParams);
  return oauthQuery ? <SignupClientPage oauthQuery={oauthQuery.toString()} /> : <GuestSignupPage />;
}

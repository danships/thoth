import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { getPagesOAuthAuth } from '@/lib/auth/config';
import { getSignedPagesOAuthQuery, type OAuthSearchParameters } from '@/lib/auth/pages-oauth-query';
import { ConsentForm } from './consent-form';

export const metadata: Metadata = { title: 'Authorize Pages access', referrer: 'no-referrer' };

export default async function ConsentPage({ searchParams }: { searchParams: Promise<OAuthSearchParameters> }) {
  const query = await getSignedPagesOAuthQuery(await searchParams);
  const oauth = await getPagesOAuthAuth();
  const clientId = query?.get('client_id');
  if (!query || !oauth || !clientId) notFound();

  const session = await oauth.auth.api.getSession({ headers: await headers() });
  if (!session) redirect(`/login?${query}`);

  const { adapter } = await oauth.auth.$context;
  const client = await adapter.findOne<{ name?: string; disabled?: boolean }>({
    model: 'oauthClient',
    where: [{ field: 'clientId', value: clientId }],
  });
  if (!client || client.disabled) notFound();

  return <ConsentForm clientName={client.name || clientId} email={session.user.email} query={query.toString()} />;
}

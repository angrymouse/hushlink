import { WatcherPage } from '@/components/WatcherPage';

export function generateStaticParams() {
  if (process.env.VEIL_STATIC_EXPORT === '1') {
    return [{ token: 'android-preview' }];
  }

  return [];
}

export default async function WatchRoute({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <WatcherPage token={token} />;
}

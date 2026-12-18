import { Frame } from '@/components/frame';
import { getCommunities, getCommunity, getMe } from '@/server/api';

export default async function CommunityLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ communityId: string }>;
}) {
  const { communityId } = await params;
  const [me, communities, community] = await Promise.all([getMe(), getCommunities(), getCommunity(communityId)]);
  const managesPlatform = me.assignments.some((a) => a.role === 'super_admin');
  return (
    <Frame me={me} community={community} manyCommunities={communities.length > 1 || managesPlatform}>
      {children}
    </Frame>
  );
}

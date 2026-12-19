import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { Member } from '@/lib/types';
import { apiGet, getCommunity, getMe } from '@/server/api';
import { MembersView } from './members-view';

export const metadata: Metadata = { title: 'Usuarios' };

export default async function MembersPage({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageUsers(community.actions)) notFound();
  const [me, members] = await Promise.all([getMe(), apiGet<Member[]>(`/communities/${communityId}/members`)]);
  return (
    <MembersView
      communityId={communityId}
      members={members}
      myUserId={me.id}
      managesEveryone={community.actions.includes('users.manage')}
      communityName={community.name}
    />
  );
}

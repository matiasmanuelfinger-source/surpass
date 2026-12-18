import { redirect } from 'next/navigation';
import { getCommunities, getMe } from '@/server/api';

export default async function Home() {
  const [me, communities] = await Promise.all([getMe(), getCommunities()]);
  const managesPlatform = me.assignments.some((a) => a.role === 'super_admin');
  if (communities.length === 1 && !managesPlatform) redirect(`/b/${communities[0].id}`);
  redirect('/barrios');
}

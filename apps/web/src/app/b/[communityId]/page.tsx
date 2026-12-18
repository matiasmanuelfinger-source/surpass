import { redirect } from 'next/navigation';
import { homeSection } from '@/lib/labels';
import { getCommunity } from '@/server/api';

export default async function CommunityHome({ params }: { params: Promise<{ communityId: string }> }) {
  const { communityId } = await params;
  const community = await getCommunity(communityId);
  const section = homeSection(community.actions);
  if (section) redirect(`/b/${communityId}/${section}`);
  return (
    <div className="vacio">
      <strong>Tu rol todavía no tiene pantallas en el panel web</strong>
      El panel de esta etapa es para la administración, la seguridad y los residentes del barrio. Si te falta un
      acceso, pedíselo a la administración.
    </div>
  );
}

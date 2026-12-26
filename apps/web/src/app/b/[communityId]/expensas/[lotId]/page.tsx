import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can } from '@/lib/labels';
import type { FeeAccount } from '@/lib/types';
import { apiGet, getCommunity } from '@/server/api';
import { AccountCard } from '../account-card';
import { PaymentForm, ReverseButton } from './entry-forms';

export const metadata: Metadata = { title: 'Cuenta de la UF' };

/** La cuenta de una UF para la administración: registrar pagos y anular lo cargado por error. */
export default async function LotAccountPage({ params }: { params: Promise<{ communityId: string; lotId: string }> }) {
  const { communityId, lotId } = await params;
  const community = await getCommunity(communityId);
  if (!can.manageFees(community.actions)) notFound();
  const account = await apiGet<FeeAccount>(`/communities/${communityId}/fees/lots/${lotId}`);
  return (
    <>
      <nav className="miga" aria-label="Estás en">
        <Link href={`/b/${communityId}/expensas`}>Expensas</Link>
      </nav>
      <div className="encabezado">
        <div>
          <h1>Cuenta de la UF {account.code}</h1>
          <p>Lo que debe suma; lo que pagó resta. Nada se borra: lo cargado por error se anula con su motivo.</p>
        </div>
      </div>
      <PaymentForm communityId={communityId} lotId={lotId} code={account.code} />
      <AccountCard
        account={account}
        actions={(e) =>
          e.kind !== 'reversal' && e.kind !== 'transfer' && e.kind !== 'refund' && !e.reversedBy && !(e.refunded > 0) ? <ReverseButton communityId={communityId} entry={e} /> : null
        }
      />
    </>
  );
}

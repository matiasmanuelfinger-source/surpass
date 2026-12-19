'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';

export function ApproveSimulated({ communityId, intentId }: { communityId: string; intentId: string }) {
  const router = useRouter();
  const approve = useSubmit();
  const back = `/b/${communityId}/expensas`;

  function send() {
    void approve.run(async () => {
      await api('POST', `/communities/${communityId}/fees/checkout/${intentId}/simulate`);
      router.push(`${back}?pago=${intentId}`);
      router.refresh();
    });
  }

  return (
    <>
      <ErrorNote message={approve.error} />
      <div className="acciones">
        <button type="button" className="boton" onClick={send} disabled={approve.pending}>
          {approve.pending ? 'Aprobando…' : 'Aprobar el pago'}
        </button>
        <Link className="boton secundario" href={back}>
          Volver sin pagar
        </Link>
      </div>
    </>
  );
}

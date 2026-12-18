import type { Metadata } from 'next';
import { Portada } from '@/components/brand';
import { ActivateForm } from './activate-form';

export const metadata: Metadata = { title: 'Activar la cuenta' };

export default async function ActivatePage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <Portada>
      {token ? (
        <ActivateForm token={token} />
      ) : (
        <div className="portada-formulario">
          <h1>Enlace incompleto</h1>
          <p>A esta dirección le falta una parte. Abrí el enlace tal como te lo enviaron o pedí uno nuevo a la administración.</p>
        </div>
      )}
    </Portada>
  );
}

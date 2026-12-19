import type { Metadata } from 'next';
import { Portada } from '@/components/brand';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Ingresar' };

/** Avisos con los que se llega a ingresar después de cerrar la sesión a propósito. */
const NOTICES: Record<string, string> = {
  sesiones: 'Cerraste la sesión en todos los dispositivos. Para seguir, ingresá de nuevo.',
  turno: 'Cerraste tu turno y tu sesión. Hasta la próxima.',
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ cerrado?: string }> }) {
  const { cerrado } = await searchParams;
  return (
    <Portada>
      <LoginForm notice={cerrado ? (NOTICES[cerrado] ?? null) : null} />
    </Portada>
  );
}

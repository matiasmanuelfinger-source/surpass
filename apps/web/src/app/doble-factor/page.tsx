import type { Metadata } from 'next';
import Link from 'next/link';
import { Portada } from '@/components/brand';
import type { Me } from '@/lib/types';
import { apiGet } from '@/server/api';
import { SetupSecondFactor } from './setup-second-factor';

export const metadata: Metadata = { title: 'Doble factor' };

/**
 * Activar el doble factor. Quien administra llega acá solo hasta activarlo: es lo único que puede
 * hacer antes. Los demás llegan desde Mi cuenta, si quieren.
 */
export default async function SecondFactorPage() {
  const me = await apiGet<Me>('/me');
  return (
    <Portada>
      {me.secondFactor.enabled ? (
        <div className="portada-formulario">
          <h1>Doble factor activado</h1>
          <p>Para entrar te pedimos la contraseña y el código de la app.</p>
          <Link href="/mi-cuenta" className="boton">
            Ir a Mi cuenta
          </Link>
        </div>
      ) : (
        <SetupSecondFactor required={me.secondFactor.required} />
      )}
    </Portada>
  );
}

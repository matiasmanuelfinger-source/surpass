'use client';

import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { CopyableLink, ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { OnlinePaymentSettings, OnlineProvider } from '@/lib/types';

type Choice = OnlineProvider | 'off';

const CURRENT: Record<Choice, string> = {
  mercadopago: 'El barrio cobra con su cuenta de Mercado Pago.',
  simulator: 'El barrio prueba el cobro en línea con pagos simulados: no se mueve plata.',
  off: 'El barrio todavía no cobra en línea: los vecinos pagan como siempre y la administración registra el pago.',
};

/** Cómo cobra el barrio en línea: con su cuenta de Mercado Pago, simulado para probar, o nada. */
export function OnlineSettingsForm({
  communityId,
  settings,
}: {
  communityId: string;
  settings: OnlinePaymentSettings;
}) {
  const id = useId();
  const router = useRouter();
  const save = useSubmit();
  const current: Choice = settings.provider ?? 'off';
  const [choice, setChoice] = useState<Choice>(current);
  const [notice, setNotice] = useState<string | null>(null);
  const realAvailable = settings.webhookUrl !== null;

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const data = new FormData(element);
    void save.run(async () => {
      setNotice(null);
      const body =
        choice === 'mercadopago'
          ? {
              provider: choice,
              accessToken: String(data.get('accessToken') ?? ''),
              webhookSecret: String(data.get('webhookSecret') ?? ''),
            }
          : { provider: choice };
      await api('PUT', `/communities/${communityId}/fees/online`, body);
      setNotice('Listo: guardaste cómo cobra el barrio.');
      element.reset();
      router.refresh();
    });
  }

  return (
    <form className="ficha seccion cobro-en-linea" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Cobro en línea</h2>
      <p>
        {CURRENT[current]}
        {settings.provider === 'mercadopago' &&
          settings.tokenHint &&
          ` Access token terminado en ${settings.tokenHint.slice(1)}.`}
      </p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <fieldset className="opciones">
        <legend>Cómo cobra el barrio</legend>
        <label>
          <input
            type="radio"
            name="provider"
            value="mercadopago"
            checked={choice === 'mercadopago'}
            disabled={!realAvailable}
            onChange={() => setChoice('mercadopago')}
          />
          Con la cuenta de Mercado Pago del barrio
        </label>
        {settings.simulatorAvailable && (
          <label>
            <input
              type="radio"
              name="provider"
              value="simulator"
              checked={choice === 'simulator'}
              onChange={() => setChoice('simulator')}
            />
            Pagos simulados, para probar sin cuenta
          </label>
        )}
        <label>
          <input
            type="radio"
            name="provider"
            value="off"
            checked={choice === 'off'}
            onChange={() => setChoice('off')}
          />
          No cobrar en línea
        </label>
      </fieldset>
      {!realAvailable && (
        <p className="apagado">
          Para cobrar con Mercado Pago, SurPass tiene que estar publicado en internet: Mercado Pago avisa cada pago a
          una dirección pública. En la PC de pruebas se usan los pagos simulados.
        </p>
      )}
      {choice === 'mercadopago' && realAvailable && (
        <div className="ficha-campos">
          <p className="apagado">
            Sacá las dos claves de la cuenta de Mercado Pago del barrio, en «Tus integraciones». Para probar, usá las
            credenciales de prueba. En «Webhooks», marcá «Pagos» y pegá esta dirección:
          </p>
          <CopyableLink url={settings.webhookUrl!} />
          <div className="campo">
            <label htmlFor={`${id}-token`}>Access token</label>
            <input
              id={`${id}-token`}
              name="accessToken"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-secreto`}>Clave secreta de los avisos (webhooks)</label>
            <input
              id={`${id}-secreto`}
              name="webhookSecret"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </div>
          <p className="apagado">Las claves se guardan cifradas y no se vuelven a mostrar.</p>
        </div>
      )}
      <ErrorNote message={save.error} />
      <div className="acciones">
        <button type="submit" className="boton" disabled={save.pending}>
          {save.pending ? 'Guardando…' : 'Guardar cómo cobra el barrio'}
        </button>
      </div>
    </form>
  );
}

'use client';

import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';
import { forgetOfflineData } from '@/lib/offline-client';

interface Setup {
  secret: string;
  qr: string;
}

/** La clave en grupos de cuatro, más fácil de copiar a mano en la app. */
const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;

export function SetupSecondFactor({ required }: { required: boolean }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [copied, setCopied] = useState(false);
  const load = useSubmit();
  const action = useSubmit();
  const asked = useRef(false);
  const runLoad = load.run;

  useEffect(() => {
    // Una sola clave por visita: pedirla de nuevo reemplaza la que ya se escaneó.
    if (asked.current) return;
    asked.current = true;
    void runLoad(async () => {
      const res = await panel<{ secret: string; otpauthUrl: string }>('POST', '/api/second-factor/setup');
      const qr = await QRCode.toString(res.otpauthUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
      setSetup({ secret: res.secret, qr });
    });
  }, [runLoad]);

  function enable(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code');
    void action.run(async () => {
      const res = await panel<{ recoveryCodes: string[] }>('POST', '/api/second-factor/enable', { code });
      setCodes(res.recoveryCodes);
    });
  }

  async function copyCodes() {
    if (!codes) return;
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function logout() {
    forgetOfflineData();
    await panel('DELETE', '/api/session').catch(() => undefined);
    window.location.assign('/ingresar');
  }

  if (codes) {
    return (
      <section className="portada-formulario doble-factor" aria-labelledby="codigos-titulo">
        <h1 id="codigos-titulo">Doble factor activado</h1>
        <p className="aviso exito" role="status">
          Listo. Desde ahora, para entrar te pedimos la contraseña y el código de la app.
        </p>
        <p>
          Guardá estos <strong>códigos de recuperación</strong> fuera del teléfono: anotalos en papel o guardalos en
          otra computadora. Si perdés el teléfono, cada uno sirve una vez para entrar. No se vuelven a mostrar.
        </p>
        <ul className="codigos-recuperacion" aria-label="Códigos de recuperación">
          {codes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
        <div className="acciones">
          <button type="button" className="boton secundario" onClick={copyCodes}>
            {copied ? 'Códigos copiados' : 'Copiar los códigos'}
          </button>
          <button type="button" className="boton" onClick={() => window.location.assign('/')}>
            Ya los guardé, seguir
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="portada-formulario doble-factor" aria-labelledby="doble-factor-titulo">
      <h1 id="doble-factor-titulo">Activá el doble factor</h1>
      <p>
        {required
          ? 'Tu cuenta administra SurPass. Para protegerla, además de la contraseña vas a entrar con un código de seis números que cambia cada 30 segundos en tu teléfono.'
          : 'Además de la contraseña, vas a entrar con un código de seis números que cambia cada 30 segundos en tu teléfono.'}
      </p>
      <ErrorNote message={load.error} />
      <ol className="pasos">
        <li>Instalá en tu teléfono una app de códigos, como Google Authenticator o Microsoft Authenticator.</li>
        <li>
          En la app, agregá una cuenta y escaneá este código.
          {setup ? (
            <>
              <span
                className="qr-doble-factor"
                role="img"
                aria-label="Código QR para la app"
                dangerouslySetInnerHTML={{ __html: setup.qr }}
              />
              <span className="apagado">¿No podés escanearlo? Elegí escribir la clave y copiá esta:</span>
              <code className="clave-doble-factor" aria-label="Clave para la app">
                {grouped(setup.secret)}
              </code>
            </>
          ) : (
            !load.error && <span className="apagado"> Preparando el código…</span>
          )}
        </li>
        <li>
          <form onSubmit={enable} className="pila" aria-label="Confirmar con un código">
            <label className="campo">
              <span>Escribí el código que muestra la app</span>
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                required
                maxLength={7}
                enterKeyHint="done"
                disabled={!setup}
              />
            </label>
            <ErrorNote message={action.error} />
            <button className="boton" disabled={!setup || action.pending}>
              {action.pending ? 'Verificando…' : 'Activar el doble factor'}
            </button>
          </form>
        </li>
      </ol>
      <button type="button" className="enlace-boton" onClick={logout}>
        Ahora no puedo: salir
      </button>
    </section>
  );
}

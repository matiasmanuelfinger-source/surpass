'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';

export function LoginForm({ notice }: { notice: string | null }) {
  const { pending, error, run, setError } = useSubmit();
  /** Con doble factor, después de la contraseña se pide el código de la app. */
  const [askCode, setAskCode] = useState(false);
  /** «Olvidé mi contraseña»: se escribe el correo y se le avisa a la administración. */
  const [forgot, setForgot] = useState(false);
  const [helpSent, setHelpSent] = useState<string | null>(null);

  function submitHelp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const res = await panel<{ message: string }>('POST', '/api/password-help', { email: data.get('email') });
      setHelpSent(res?.message ?? null);
    });
  }

  if (forgot) {
    return (
      <form key="olvide" className="portada-formulario" onSubmit={submitHelp} aria-label="Olvidé mi contraseña">
        <h1>Olvidé mi contraseña</h1>
        {helpSent ? (
          <p className="aviso exito" role="status">
            {helpSent}
          </p>
        ) : (
          <>
            <p>Escribí tu correo. Le avisamos a la administración de tu barrio para que te mande un enlace y elijas una contraseña nueva.</p>
            <label className="campo">
              <span>Correo</span>
              <input name="email" type="email" autoComplete="username" required autoFocus />
            </label>
            <ErrorNote message={error} />
            <button className="boton" disabled={pending}>
              {pending ? 'Avisando…' : 'Avisar a la administración'}
            </button>
          </>
        )}
        <button
          type="button"
          className="enlace-boton"
          onClick={() => {
            setError(null);
            setHelpSent(null);
            setForgot(false);
          }}
        >
          Volver a ingresar
        </button>
      </form>
    );
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const res = await panel<{ secondFactor?: boolean } | undefined>('POST', '/api/session', {
        email: data.get('email'),
        password: data.get('password'),
      });
      if (res?.secondFactor) setAskCode(true);
      else window.location.assign('/');
    });
  }

  function submitCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await panel('POST', '/api/session/second-factor', { code: data.get('code') });
      window.location.assign('/');
    });
  }

  if (askCode) {
    return (
      // La clave distinta hace que el campo del código sea nuevo y no herede lo escrito en el correo.
      <form key="codigo" className="portada-formulario" onSubmit={submitCode}>
        <h1>Código de la app</h1>
        <p>Abrí la app de códigos en tu teléfono (Google Authenticator u otra) y escribí el de SurPass.</p>
        <label className="campo">
          <span>Código</span>
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            autoFocus
            maxLength={20}
            enterKeyHint="go"
          />
        </label>
        <ErrorNote message={error} />
        <button className="boton" disabled={pending}>
          {pending ? 'Verificando…' : 'Entrar'}
        </button>
        <p className="apagado" style={{ fontSize: '0.8125rem' }}>
          ¿Perdiste el teléfono? Escribí uno de tus códigos de recuperación. Si tampoco los tenés, pedile a otro
          administrador que te quite el doble factor.
        </p>
        <button
          type="button"
          className="enlace-boton"
          onClick={() => {
            setError(null);
            setAskCode(false);
          }}
        >
          Volver a escribir la contraseña
        </button>
      </form>
    );
  }

  return (
    <form key="clave" className="portada-formulario" onSubmit={submit}>
      <h1>Ingresar</h1>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <label className="campo">
        <span>Correo</span>
        <input name="email" type="email" autoComplete="username" required autoFocus />
      </label>
      <label className="campo">
        <span>Contraseña</span>
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      <ErrorNote message={error} />
      <button className="boton" disabled={pending}>
        {pending ? 'Ingresando…' : 'Ingresar'}
      </button>
      <p className="apagado" style={{ fontSize: '0.8125rem' }}>
        Si todavía no tenés contraseña, pedile el enlace de activación a la administración de tu barrio.
      </p>
      <button
        type="button"
        className="enlace-boton"
        onClick={() => {
          setError(null);
          setForgot(true);
        }}
      >
        Olvidé mi contraseña
      </button>
    </form>
  );
}

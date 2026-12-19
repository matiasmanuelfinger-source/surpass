'use client';

import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';

export function LoginForm({ notice }: { notice: string | null }) {
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      await panel('POST', '/api/session', { email: data.get('email'), password: data.get('password') });
      window.location.assign('/');
    });
  }

  return (
    <form className="portada-formulario" onSubmit={submit}>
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
      <p className="apagado" style={{ fontSize: '0.8125rem' }}>
        Si te olvidaste la contraseña, pedile a la administración de tu barrio un enlace para cambiarla.
      </p>
    </form>
  );
}

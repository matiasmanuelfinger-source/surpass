'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';

/** Contraseña nueva con el enlace que generó la administración. Después se ingresa como siempre. */
export function ResetForm({ token }: { token: string }) {
  const { pending, error, run, setError } = useSubmit();
  const [email, setEmail] = useState<string | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get('password'));
    if (password !== data.get('repeat')) {
      setError('Las dos contraseñas no coinciden.');
      return;
    }
    void run(async () => {
      const result = await panel<{ email: string }>('POST', '/api/reset-password', { token, password });
      setEmail(result.email);
    });
  }

  if (email) {
    return (
      <div className="portada-formulario">
        <h1>Contraseña cambiada</h1>
        <p>
          Ya podés ingresar con <strong>{email}</strong> y la contraseña nueva. Se cerraron las sesiones que tenías
          abiertas.
        </p>
        <a className="boton" href="/ingresar">
          Ingresar
        </a>
      </div>
    );
  }

  return (
    <form className="portada-formulario" onSubmit={submit}>
      <h1>Elegir una contraseña nueva</h1>
      <p>La anterior deja de servir, y se cierran las sesiones que tengas abiertas en otras computadoras o teléfonos.</p>
      <div className="campo">
        <label htmlFor="clave-nueva">Contraseña nueva</label>
        <input
          id="clave-nueva"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
          autoFocus
          aria-describedby="clave-nueva-ayuda"
        />
        <small id="clave-nueva-ayuda">Al menos 10 caracteres. Una frase corta funciona bien.</small>
      </div>
      <label className="campo">
        <span>Repetí la contraseña</span>
        <input name="repeat" type="password" autoComplete="new-password" minLength={10} required />
      </label>
      <ErrorNote message={error} />
      <button className="boton" disabled={pending}>
        {pending ? 'Guardando…' : 'Guardar la contraseña nueva'}
      </button>
    </form>
  );
}

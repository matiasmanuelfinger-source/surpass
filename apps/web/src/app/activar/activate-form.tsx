'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { panel, useSubmit } from '@/lib/client';

export function ActivateForm({ token }: { token: string }) {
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
      const result = await panel<{ email: string }>('POST', '/api/activate', { token, password });
      setEmail(result.email);
    });
  }

  if (email) {
    return (
      <div className="portada-formulario">
        <h1>Cuenta activada</h1>
        <p>
          Ya podés ingresar con <strong>{email}</strong> y la contraseña que elegiste.
        </p>
        <a className="boton" href="/ingresar">
          Ingresar
        </a>
      </div>
    );
  }

  return (
    <form className="portada-formulario" onSubmit={submit}>
      <h1>Activar la cuenta</h1>
      <p>Elegí la contraseña con la que vas a ingresar a SurPass.</p>
      <div className="campo">
        <label htmlFor="clave-nueva">Contraseña</label>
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
        {pending ? 'Activando…' : 'Activar la cuenta'}
      </button>
    </form>
  );
}

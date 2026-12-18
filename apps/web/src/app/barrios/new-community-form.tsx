'use client';

import { useRouter } from 'next/navigation';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import type { Community } from '@/lib/types';

export function NewCommunityForm() {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const created = await api<Community>('POST', '/communities', { name: data.get('name'), kind: data.get('kind') });
      // El paso siguiente natural es dar de alta a quien lo va a administrar.
      router.push(`/b/${created.id}/usuarios`);
    });
  }

  return (
    <form className="formulario" onSubmit={submit}>
      <label className="campo">
        <span>Nombre</span>
        <input name="name" required maxLength={120} />
      </label>
      <label className="campo angosto">
        <span>Tipo</span>
        <select name="kind" defaultValue="barrio">
          <option value="barrio">Barrio</option>
          <option value="country">Country</option>
          <option value="club">Club</option>
        </select>
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar barrio'}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}

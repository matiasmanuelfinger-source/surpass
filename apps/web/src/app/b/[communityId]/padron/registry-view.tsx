'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { KIND_LABEL, STATUS_LABEL } from '@/lib/labels';
import type { Lot, LotListItem, Person } from '@/lib/types';

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export function RegistryView({
  communityId,
  lots,
  canWrite,
}: {
  communityId: string;
  lots: LotListItem[];
  canWrite: boolean;
}) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [people, setPeople] = useState<Person[] | null>(null);
  const base = `/b/${communityId}/padron`;

  const term = query.trim();
  const shownLots = useMemo(() => {
    // Las dadas de baja quedan al final.
    const ordered = [...lots.filter((lot) => !lot.retiredAt), ...lots.filter((lot) => lot.retiredAt)];
    if (term === '') return ordered;
    const needle = plain(term);
    return ordered.filter((lot) => plain(lot.code).includes(needle) || plain(lot.block ?? '').includes(needle));
  }, [lots, term]);
  // La columna Manzana aparece solo si el barrio usa manzanas.
  const withBlocks = lots.some((lot) => lot.block);

  // La búsqueda de personas espera a que se deje de escribir, para no consultar en cada tecla.
  useEffect(() => {
    if (term.length < 2) {
      setPeople(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      api<Person[]>('GET', `/communities/${communityId}/persons?search=${encodeURIComponent(term)}`)
        .then((found) => !cancelled && setPeople(found))
        .catch(() => !cancelled && setPeople([]));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term, communityId]);

  const active = lots.filter((lot) => !lot.retiredAt);
  const retired = lots.length - active.length;
  const residents = active.reduce((sum, lot) => sum + lot.residentCount, 0);

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Padrón</h1>
          <p>
            {active.length} UF y {residents}{' '}
            {residents === 1 ? 'persona vinculada' : 'personas vinculadas'}
            {retired > 0 && `. ${retired === 1 ? '1 UF dada de baja' : `${retired} UF dadas de baja`}`}.
          </p>
        </div>
        {canWrite && (
          <div className="acciones">
            <Link className="boton secundario" href={`${base}/importar`}>
              Importar planilla
            </Link>
            <button
              type="button"
              className={adding ? 'boton secundario' : 'boton'}
              onClick={() => setAdding((v) => !v)}
              aria-expanded={adding}
            >
              {adding ? 'Cancelar' : 'Agregar UF'}
            </button>
          </div>
        )}
      </div>

      {adding && <NewLotForm communityId={communityId} onDone={() => setAdding(false)} />}

      <label className="campo" style={{ maxWidth: '28rem', margin: '1rem 0' }}>
        <span>Buscar por UF, manzana, nombre o documento</span>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>

      {people !== null && people.length > 0 && (
        <section style={{ marginBottom: '2rem' }}>
          <h2 style={{ marginBottom: '0.75rem' }}>Personas</h2>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Documento</th>
                  <th>UF</th>
                </tr>
              </thead>
              <tbody>
                {people.map((person) => (
                  <tr key={person.id}>
                    <td>{person.fullName}</td>
                    <td>{person.documentNumber ?? <span className="apagado">Sin documento</span>}</td>
                    <td>
                      {person.lots.length === 0 ? (
                        <span className="apagado">Sin UF</span>
                      ) : (
                        <span className="acciones" style={{ gap: '0.5rem' }}>
                          {person.lots.map((lot) => (
                            <Link key={`${lot.lotId}-${lot.kind}`} href={`${base}/lotes/${lot.lotId}`}>
                              {lot.code} ({KIND_LABEL[lot.kind].toLowerCase()})
                            </Link>
                          ))}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {term !== '' && people !== null && <h2 style={{ marginBottom: '0.75rem' }}>UF</h2>}
      {lots.length === 0 ? (
        <div className="vacio">
          <strong>El padrón está vacío</strong>
          {canWrite
            ? 'Importá la planilla del barrio o agregá la primera UF a mano.'
            : 'La administración todavía no cargó UF.'}
        </div>
      ) : shownLots.length === 0 ? (
        <div className="vacio">Ninguna UF coincide con «{term}».</div>
      ) : (
        <div className="tabla-caja">
          <table>
            <thead>
              <tr>
                <th>UF</th>
                {withBlocks && <th>Manzana</th>}
                <th>Titular</th>
                <th>Teléfono</th>
                <th className="numero">Personas</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {shownLots.map((lot) => (
                <tr key={lot.id} className="clic">
                  <td>
                    <Link className="fila-enlace" href={`${base}/lotes/${lot.id}`}>
                      {lot.code}
                    </Link>
                  </td>
                  {withBlocks && <td>{lot.block}</td>}
                  <td>{lot.holder?.fullName ?? <span className="apagado">Sin titular</span>}</td>
                  <td>{lot.holder?.phone}</td>
                  <td className="numero">{lot.residentCount}</td>
                  <td>
                    {lot.retiredAt ? (
                      <span className="etiqueta">
                        {lot.mergedIntoCode ? `Unida a la UF ${lot.mergedIntoCode}` : 'Dada de baja'}
                      </span>
                    ) : (
                      <span className={lot.status === 'occupied' ? 'apagado' : 'etiqueta dorada'}>
                        {STATUS_LABEL[lot.status]}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function NewLotForm({ communityId, onDone }: { communityId: string; onDone: () => void }) {
  const router = useRouter();
  const { pending, error, run } = useSubmit();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run(async () => {
      const lot = await api<Lot>('POST', `/communities/${communityId}/lots`, {
        code: data.get('code'),
        block: data.get('block'),
        status: data.get('status'),
      });
      onDone();
      router.push(`/b/${communityId}/padron/lotes/${lot.id}`);
    });
  }

  return (
    <form className="formulario" onSubmit={submit}>
      <label className="campo angosto">
        <span>UF</span>
        <input name="code" required maxLength={40} autoFocus />
      </label>
      <label className="campo angosto">
        <span>Manzana</span>
        <input name="block" maxLength={40} />
      </label>
      <label className="campo angosto">
        <span>Estado</span>
        <select name="status" defaultValue="occupied">
          <option value="occupied">Ocupada</option>
          <option value="vacant">Desocupada</option>
          <option value="under_construction">En obra</option>
        </select>
      </label>
      <button className="boton" disabled={pending}>
        {pending ? 'Agregando…' : 'Agregar UF'}
      </button>
      <ErrorNote message={error} />
    </form>
  );
}

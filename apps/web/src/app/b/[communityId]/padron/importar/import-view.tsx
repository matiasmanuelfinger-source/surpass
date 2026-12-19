'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { ApiError, api, useSubmit } from '@/lib/client';
import type { ImportResult, Tally } from '@/lib/types';
import { xlsxToCsv } from '@/lib/xlsx';

interface RowError {
  row: number;
  field: string;
  message: string;
}

const TEMPLATE = [
  'lote;manzana;nombre;documento;vinculo;telefono;email;desde;hasta;patente',
  '12;Manzana 4;Ana Pérez;30123456;propietario;1155550000;ana@example.com;;;AB123CD',
  '12;Manzana 4;Beto Pérez;31222333;conviviente;;;;;',
  '15;Manzana 4;Carla Ruiz;28999888;inquilino;;;01/03/2026;28/02/2027;',
].join('\r\n');

/** Lee el archivo como UTF-8 y, si no lo es (Excel suele guardar en Windows-1252), reintenta con esa codificación. */
async function readSheet(file: File): Promise<string> {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function ImportView({ communityId }: { communityId: string }) {
  const { pending, error, run } = useSubmit();
  const [fileName, setFileName] = useState<string | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [rowErrors, setRowErrors] = useState<RowError[]>([]);
  const [done, setDone] = useState<ImportResult | null>(null);

  // El BOM inicial hace que Excel abra el modelo con los acentos bien.
  const templateHref = useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(`\uFEFF${TEMPLATE}`)}`, []);

  async function send(text: string, dryRun: boolean): Promise<ImportResult | null> {
    try {
      return await api<ImportResult>('POST', `/communities/${communityId}/registry/import`, { csv: text, dryRun });
    } catch (err) {
      const detail = err instanceof ApiError ? (err.detail as { errors?: RowError[] } | null) : null;
      if (err instanceof ApiError && err.status === 400 && detail?.errors?.every((e) => typeof e.row === 'number')) {
        setRowErrors(detail.errors);
        return null;
      }
      throw err;
    }
  }

  function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setPreview(null);
    setDone(null);
    setRowErrors([]);
    setCsv(null);
    setFileName(file?.name ?? null);
    if (!file) return;
    void run(async () => {
      if (/\.xls$/i.test(file.name)) {
        throw new Error('Ese archivo es de un Excel viejo (.xls). Guardalo como «Libro de Excel (.xlsx)» y elegilo de nuevo.');
      }
      // Del .xlsx se lee la primera hoja, y la API la recibe igual que un CSV.
      const text = /\.xlsx$/i.test(file.name) ? await xlsxToCsv(await file.arrayBuffer()) : await readSheet(file);
      setCsv(text);
      setPreview(await send(text, true));
    });
  }

  function confirm() {
    if (!csv) return;
    void run(async () => {
      const result = await send(csv, false);
      if (result) {
        setDone(result);
        setPreview(null);
        setCsv(null);
      }
    });
  }

  return (
    <div className="pila" style={{ gap: '1.5rem' }}>
      <div className="formulario columna">
        <p>
          La planilla lleva <strong>una fila por persona</strong>, con estas columnas: UF, manzana, nombre,
          documento, vínculo, teléfono, email, desde, hasta y patente. Solo «lote» (o «uf») es obligatoria. El vínculo puede
          ser propietario, conviviente, inquilino, empleado o proveedor; un inquilino necesita la fecha «hasta».
        </p>
        <p>
          <a href={templateHref} download="padron-modelo.csv">
            Descargar la planilla modelo
          </a>
        </p>
        <div className="campo" style={{ maxWidth: '28rem' }}>
          <label htmlFor="archivo-padron">Planilla de Excel o CSV</label>
          <input
            id="archivo-padron"
            type="file"
            accept=".xlsx,.csv,text/csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={chooseFile}
            disabled={pending}
            aria-describedby="archivo-padron-ayuda"
          />
          <small id="archivo-padron-ayuda">
            Sirve el .xlsx tal como lo guarda Excel: se lee la primera hoja. También un CSV separado por comas o punto y
            coma.
          </small>
        </div>
      </div>

      {pending && <p role="status">Revisando {fileName}…</p>}
      <ErrorNote message={error} />

      {rowErrors.length > 0 && (
        <section className="pila">
          <p className="aviso error" role="alert">
            La planilla tiene {rowErrors.length} {rowErrors.length === 1 ? 'error' : 'errores'} y no se importó nada.
            Corregilos en el archivo y volvé a elegirlo.
          </p>
          <div className="tabla-caja">
            <table>
              <thead>
                <tr>
                  <th className="numero">Fila</th>
                  <th>Columna</th>
                  <th>Qué pasa</th>
                </tr>
              </thead>
              <tbody>
                {rowErrors.slice(0, 200).map((e, i) => (
                  <tr key={i}>
                    <td className="numero">{e.row}</td>
                    <td>{e.field}</td>
                    <td>{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rowErrors.length > 200 && <p className="apagado">Se muestran los primeros 200 errores.</p>}
        </section>
      )}

      {preview && (
        <section className="pila">
          <h2>Esto es lo que se va a cargar</h2>
          <Summary result={preview} verb="A crear" />
          <Notes result={preview} />
          <div className="acciones">
            <button type="button" className="boton dorado" onClick={confirm} disabled={pending}>
              {pending ? 'Importando…' : 'Confirmar la importación'}
            </button>
            <span className="apagado">Lo que ya existe en el padrón no se modifica.</span>
          </div>
        </section>
      )}

      {done && (
        <section className="pila">
          <p className="aviso exito" role="status">
            Importación terminada.
          </p>
          <Summary result={done} verb="Creados" />
          <Notes result={done} />
          <p>
            <Link className="boton" href={`/b/${communityId}/padron`}>
              Ver el padrón
            </Link>
          </p>
        </section>
      )}
    </div>
  );
}

function Summary({ result, verb }: { result: ImportResult; verb: string }) {
  const items: [string, Tally][] = [
    ['UF', result.lots],
    ['Personas', result.persons],
    ['Vínculos con UF', result.links],
    ['Vehículos', result.vehicles],
  ];
  return (
    <dl className="resumen" aria-label={verb}>
      {items.map(([label, tally]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {tally.created}
            <small>{tally.existing > 0 ? `${tally.existing} ya estaban` : 'nuevos'}</small>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Notes({ result }: { result: ImportResult }) {
  return (
    <>
      {result.ignoredColumns.length > 0 && (
        <p className="aviso nota">
          Columnas que no se usan: {result.ignoredColumns.join(', ')}.
        </p>
      )}
      {result.warnings.length > 0 && (
        <div className="aviso nota">
          <strong>Para revisar</strong>
          <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.25rem' }}>
            {result.warnings.slice(0, 100).map((w, i) => (
              <li key={i}>
                Fila {w.row}: {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatDayTime } from '@/lib/labels';
import type { CommunityBrand } from '@/lib/types';

/** Los colores de SurPass, los que usa el barrio mientras no elija los suyos. */
const SURPASS = { color: '#000000', accent: '#d6aa4a' };
/** El panel achica el logo a este lado como mucho: alcanza para el menú y el ingreso. */
const LOGO_SIDE = 512;
const MIN_SIDE = 64;
const MAX_BYTES = 300_000;

/** Lee la imagen elegida y la devuelve como PNG achicado, conservando el fondo transparente. */
async function logoToPng(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('No se pudo leer la imagen. Probá con un PNG o un JPG.');
  });
  if (Math.min(bitmap.width, bitmap.height) < MIN_SIDE)
    throw new Error(`El logo es muy chico: tiene que medir al menos ${MIN_SIDE} px de cada lado.`);
  for (let side = LOGO_SIDE; side >= 128; side = Math.round(side * 0.75)) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(MIN_SIDE, Math.round(bitmap.width * scale));
    canvas.height = Math.max(MIN_SIDE, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/png');
    if ((dataUrl.length * 3) / 4 <= MAX_BYTES) return dataUrl;
  }
  throw new Error('El logo pesa demasiado aun achicado. Probá con uno más simple o de menos colores.');
}

export function BrandView({ communityId, brand }: { communityId: string; brand: CommunityBrand }) {
  const id = useId();
  const router = useRouter();
  const base = `/communities/${communityId}/brand`;
  const form = useSubmit();
  const logo = useSubmit();
  const fileRef = useRef<HTMLInputElement>(null);
  const [color, setColor] = useState(brand.color ?? SURPASS.color);
  const [accent, setAccent] = useState(brand.accent ?? SURPASS.accent);
  const [notice, setNotice] = useState<string | null>(null);
  const [origin, setOrigin] = useState('');
  const [removing, setRemoving] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);

  const custom = color !== SURPASS.color || accent !== SURPASS.accent;

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const loginSlug = String(new FormData(event.currentTarget).get('loginSlug') ?? '').trim();
    void form.run(async () => {
      setNotice(null);
      await api('PUT', base, {
        loginSlug: loginSlug || null,
        color: custom ? color : null,
        accent: custom ? accent : null,
      });
      setNotice(
        loginSlug
          ? `Marca guardada. La pantalla de ingreso del barrio es ${origin}/ingresar/${loginSlug}.`
          : 'Marca guardada.',
      );
      router.refresh();
    });
  }

  function useSurPass() {
    setColor(SURPASS.color);
    setAccent(SURPASS.accent);
  }

  function pick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void logo.run(async () => {
      setNotice(null);
      const dataUrl = await logoToPng(file);
      await api('POST', `${base}/logo`, { dataUrl });
      setNotice('Logo guardado. Ya se ve en el menú y en la pantalla de ingreso del barrio.');
      router.refresh();
    });
  }

  function removeLogo() {
    void logo.run(async () => {
      await api('DELETE', `${base}/logo`);
      setRemoving(false);
      setNotice('Logo quitado. El barrio se muestra solo con su nombre.');
      router.refresh();
    });
  }

  const loginUrl = brand.loginSlug ? `${origin}/ingresar/${brand.loginSlug}` : null;

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Marca del barrio</h1>
          <p>
            El logo, los colores del menú y la pantalla de ingreso propia de {brand.name}. Mientras no elijas nada, el
            panel usa la marca de SurPass.
          </p>
        </div>
      </div>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}

      <section className="ficha" aria-labelledby={`${id}-logo`}>
        <h2 id={`${id}-logo`}>Logo</h2>
        <p className="apagado">
          PNG o JPG de al menos {MIN_SIDE} px. Mejor con fondo transparente: va sobre el color principal. El panel lo
          achica antes de guardarlo.
        </p>
        {brand.logo ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/backend${base}/logo?v=${brand.logo.version}`}
              alt={`Logo de ${brand.name}`}
              className="logo-vista"
              style={{ background: color }}
            />
            <p className="apagado">
              Lo cargó {brand.logo.uploadedByName} el {formatDayTime(brand.logo.uploadedAt)}.
            </p>
          </>
        ) : (
          <p>Sin logo: el menú y el ingreso muestran solo el nombre del barrio.</p>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg"
          hidden
          aria-label="Archivo del logo"
          onChange={pick}
        />
        <ErrorNote message={logo.error} />
        <span className="acciones">
          <button
            type="button"
            className="boton secundario"
            disabled={logo.pending}
            onClick={() => fileRef.current?.click()}
          >
            {logo.pending ? 'Guardando…' : brand.logo ? 'Cambiar el logo' : 'Cargar el logo'}
          </button>
          {brand.logo &&
            (removing ? (
              <>
                <button type="button" className="boton peligro" disabled={logo.pending} onClick={removeLogo}>
                  Sí, quitar el logo
                </button>
                <button type="button" className="boton secundario" onClick={() => setRemoving(false)}>
                  Cancelar
                </button>
              </>
            ) : (
              <button type="button" className="boton secundario" onClick={() => setRemoving(true)}>
                Quitar el logo
              </button>
            ))}
        </span>
      </section>

      <form className="ficha" aria-labelledby={`${id}-colores`} onSubmit={save}>
        <h2 id={`${id}-colores`}>Colores e ingreso</h2>
        <div className="ficha-campos">
          <div className="marca-colores">
            <div className="campo">
              <label htmlFor={`${id}-color`}>Color principal</label>
              <input id={`${id}-color`} type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </div>
            <div className="campo">
              <label htmlFor={`${id}-acento`}>Color de acento</label>
              <input id={`${id}-acento`} type="color" value={accent} onChange={(e) => setAccent(e.target.value)} />
            </div>
            {custom && (
              <button type="button" className="boton chico secundario" onClick={useSurPass}>
                Volver a los colores de SurPass
              </button>
            )}
          </div>
          <small>
            El principal va de fondo en el menú y en el ingreso, con texto claro encima: tiene que ser oscuro. El de
            acento marca la sección abierta.
          </small>
          <div
            className="marca-muestra"
            aria-label="Así se ve el menú"
            role="img"
            style={{ ['--negro' as string]: color, ['--dorado' as string]: accent }}
          >
            <div className="marca-muestra-lateral">
              <strong>{brand.name}</strong>
              <span>Padrón</span>
              <small>Movimientos</small>
              <small>Reportes</small>
            </div>
            <div className="marca-muestra-cuerpo" />
          </div>
          <div className="campo">
            <label htmlFor={`${id}-direccion`}>Dirección de la pantalla de ingreso (opcional)</label>
            <input
              id={`${id}-direccion`}
              name="loginSlug"
              defaultValue={brand.loginSlug ?? ''}
              maxLength={40}
              placeholder="los-robles"
              pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]"
              autoCapitalize="none"
              spellCheck={false}
            />
            <small>
              En minúsculas, con letras, números y guiones. Queda {origin || 'la dirección del panel'}/ingresar/
              <em>dirección</em>, con el logo y los colores del barrio.
            </small>
          </div>
          {loginUrl && (
            <p>
              Pantalla de ingreso del barrio:{' '}
              <a href={loginUrl} target="_blank" rel="noreferrer">
                {loginUrl}
              </a>
            </p>
          )}
          <ErrorNote message={form.error} />
          <div className="acciones">
            <button type="submit" className="boton grande" disabled={form.pending}>
              {form.pending ? 'Guardando…' : 'Guardar la marca'}
            </button>
          </div>
        </div>
      </form>
    </>
  );
}

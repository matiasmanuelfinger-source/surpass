'use client';

import { PhotoField } from '@/app/b/[communityId]/guardia/photo-field';

/** Fotos que se adjuntan a un pedido o a un acta. La API repite el tope. */
export const MAX_ATTACHED_PHOTOS = 3;

/**
 * Elegir hasta 3 fotos antes de mandar: se ven chicas, cada una con su botón para quitarla.
 * `noun` completa los textos: «del pedido», «del acta».
 */
export function PhotoPicker({
  photos,
  onChange,
  noun,
}: {
  photos: string[];
  onChange: (photos: string[]) => void;
  noun: string;
}) {
  return (
    <div className="campo">
      <span>Fotos (opcional, hasta {MAX_ATTACHED_PHOTOS})</span>
      {photos.length > 0 && (
        <ul className="libro-fotos" aria-label={`Fotos ${noun}`}>
          {photos.map((photo, index) => (
            <li key={photo.slice(-24) + index}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo} alt={`Foto ${index + 1} ${noun}`} />
              <button
                type="button"
                className="boton chico secundario"
                onClick={() => onChange(photos.filter((_, i) => i !== index))}
              >
                Quitar la foto {index + 1}
              </button>
            </li>
          ))}
        </ul>
      )}
      {photos.length < MAX_ATTACHED_PHOTOS && (
        <PhotoField key={photos.length} value={null} onChange={(photo) => photo && onChange([...photos, photo])} />
      )}
    </div>
  );
}

/**
 * Las fotos ya guardadas, chicas; cada una abre la original en otra pestaña. `base` es la dirección
 * de las fotos sin la posición (texto, así sirve también desde una página del servidor).
 */
export function PhotoStrip({ count, base, noun }: { count: number; base: string; noun: string }) {
  if (count === 0) return null;
  const urlOf = (position: number) => `${base}/${position}`;
  return (
    <div className="novedad-fotos">
      {Array.from({ length: count }, (_, i) => i + 1).map((position) => (
        <a key={position} href={urlOf(position)} target="_blank" rel="noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={urlOf(position)} alt={`Foto ${position} ${noun}`} loading="lazy" />
        </a>
      ))}
    </div>
  );
}

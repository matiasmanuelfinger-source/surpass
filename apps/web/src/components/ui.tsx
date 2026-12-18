'use client';

import { useState } from 'react';

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="aviso error" role="alert">
      {message}
    </p>
  );
}

/** Botón para acciones que quitan algo: pide una segunda confirmación en el lugar, sin ventanas del navegador. */
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  disabled,
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="boton chico secundario" onClick={() => setAsking(true)} disabled={disabled}>
        {label}
      </button>
    );
  }
  return (
    <span className="acciones" style={{ justifyContent: 'flex-end', gap: '0.375rem' }}>
      <button
        type="button"
        className="boton chico peligro"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="boton chico secundario" onClick={() => setAsking(false)}>
        Cancelar
      </button>
    </span>
  );
}

/** Enlace para compartir, con botón para copiarlo. Si el navegador no deja copiar, se puede seleccionar a mano. */
export function CopyableLink({ url, children }: { url: string; children?: React.ReactNode }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  }
  return (
    <>
      <code className="codigo-enlace">{url}</code>
      <div className="acciones">
        <button type="button" className="boton secundario" onClick={copy}>
          Copiar enlace
        </button>
        {children}
        {copied === 'yes' && (
          <span className="etiqueta verde" role="status">
            Enlace copiado
          </span>
        )}
        {copied === 'no' && (
          <span className="apagado" role="status">
            Este navegador no deja copiar solo: seleccioná el enlace y copialo a mano.
          </span>
        )}
      </div>
    </>
  );
}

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

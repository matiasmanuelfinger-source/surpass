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

/** Hora en 24 h, como 20:00. El selector de hora del navegador muestra a. m. y p. m. según el idioma. */
export const HOUR_PATTERN = '([01][0-9]|2[0-3]):[0-5][0-9]';

export function HourInput(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={5}
      pattern={HOUR_PATTERN}
      title="Escribí la hora en 24 h, como 20:00"
      placeholder="00:00"
      {...props}
    />
  );
}

/**
 * Día y hora en dos campos: el día con el calendario del navegador y la hora en 24 h. Manda el
 * valor junto (AAAA-MM-DDTHH:MM) en un campo oculto con `name`, como el de fecha y hora del navegador.
 */
export function DayAndHour({
  label,
  name,
  defaultValue = '',
  value,
  onChange,
  min,
  max,
  hint,
}: {
  label: string;
  name?: string;
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  min?: string;
  max?: string;
  hint?: string;
}) {
  const [own, setOwn] = useState(defaultValue);
  const current = value ?? own;
  const [day = '', hour = ''] = current.split('T');
  const set = (nextDay: string, nextHour: string) => {
    const next = nextDay || nextHour ? `${nextDay}T${nextHour}` : '';
    setOwn(next);
    onChange?.(next);
  };
  return (
    <fieldset className="campo dia-y-hora">
      <legend>{label}</legend>
      <div>
        <input
          type="date"
          aria-label="Día"
          required
          value={day}
          min={min?.slice(0, 10)}
          max={max?.slice(0, 10)}
          onChange={(e) => set(e.target.value, hour)}
        />
        <HourInput aria-label="Hora" required value={hour} onChange={(e) => set(day, e.target.value)} />
      </div>
      {hint && <small>{hint}</small>}
      {name && <input type="hidden" name={name} value={current} />}
    </fieldset>
  );
}

/**
 * Formulario para cargar algo nuevo, plegado detrás de un botón: así lo que ya está cargado se ve
 * primero. Abierto de entrada cuando todavía no hay nada.
 */
export function NewItem({ label, open, children }: { label: string; open: boolean; children: React.ReactNode }) {
  // Se decide al abrir la pantalla; después lo abre y lo cierra la persona.
  const [shown, setShown] = useState(open);
  return (
    <details className="nuevo-item" open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary className="boton">{label}</summary>
      {children}
    </details>
  );
}

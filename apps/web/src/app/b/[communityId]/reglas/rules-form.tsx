'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMinutes } from '@/lib/labels';
import type { AccessRuleKey, AccessRules, AccessRulesView } from '@/lib/types';

const FIELDS: { key: AccessRuleKey; group: string; label: string; unit: string; help: string }[] = [
  {
    key: 'consultationTimeoutSeconds',
    group: 'Consulta a la UF',
    label: 'Espera antes de llamar por teléfono',
    unit: 'segundos',
    help: 'Cuánto espera la guardia la respuesta de la UF por el portal. Pasado ese tiempo, el puesto muestra los teléfonos para llamar.',
  },
  {
    key: 'invitationMarginHours',
    group: 'Invitaciones',
    label: 'Margen de una invitación con fecha',
    unit: 'horas',
    help: 'Horas antes y después del día invitado en que el invitado entra igual. Con 0, vale solo ese día.',
  },
  {
    key: 'maxInvitationDays',
    group: 'Invitaciones',
    label: 'Largo máximo de una invitación por varios días',
    unit: 'días',
    help: 'Un residente no puede crear una invitación que abarque más días que estos.',
  },
  {
    key: 'deliveryStayMinutes',
    group: 'Permanencias',
    label: 'Permanencia máxima de un delivery',
    unit: 'minutos',
    help: 'Pasado ese tiempo sin registrar la salida, el puesto lo marca como excedido.',
  },
  {
    key: 'serviceStayMinutes',
    group: 'Permanencias',
    label: 'Permanencia máxima de un servicio',
    unit: 'minutos',
    help: 'Pasado ese tiempo sin registrar la salida, el puesto lo marca como excedido.',
  },
];
const GROUPS = [...new Set(FIELDS.map((field) => field.group))];

const asText = (rules: AccessRules) =>
  Object.fromEntries(Object.entries(rules).map(([key, value]) => [key, String(value)])) as Record<AccessRuleKey, string>;

export function RulesForm({ communityId, initial }: { communityId: string; initial: AccessRulesView }) {
  const [saved, setSaved] = useState(initial.rules);
  const [values, setValues] = useState(() => asText(initial.rules));
  const [notice, setNotice] = useState<string | null>(null);
  const { pending, error, run } = useSubmit();
  const dirty = FIELDS.some(({ key }) => values[key] !== String(saved[key]));

  const save = () =>
    run(async () => {
      setNotice(null);
      const rules = Object.fromEntries(FIELDS.map(({ key }) => [key, Number(values[key])]));
      const view = await api<AccessRulesView>('PUT', `/communities/${communityId}/access-rules`, rules);
      setSaved(view.rules);
      setValues(asText(view.rules));
      setNotice('Reglas guardadas. Rigen desde ahora, para lo que se registre de acá en adelante.');
    });

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Reglas de acceso</h1>
          <p>Los tiempos con los que trabaja este barrio. Un cambio rige desde que se guarda y no toca lo que ya está registrado.</p>
        </div>
      </div>

      <form
        className="reglas"
        aria-label="Reglas de acceso"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {GROUPS.map((group) => (
          <fieldset key={group} className="ficha reglas-grupo">
            <legend>{group}</legend>
            {FIELDS.filter((field) => field.group === group).map(({ key, label, unit, help }) => {
              const { min, max } = initial.limits[key];
              const factory = initial.factory[key];
              const typed = Number(values[key]);
              return (
                <div key={key} className="regla">
                  <label htmlFor={`regla-${key}`}>{label}</label>
                  <div className="regla-valor">
                    <input
                      id={`regla-${key}`}
                      type="number"
                      inputMode="numeric"
                      min={min}
                      max={max}
                      step={1}
                      required
                      value={values[key]}
                      onChange={(e) => {
                        setNotice(null);
                        setValues({ ...values, [key]: e.target.value });
                      }}
                      aria-describedby={`regla-${key}-ayuda`}
                    />
                    <span>
                      {unit}
                      {unit === 'minutos' && Number.isInteger(typed) && typed >= 60 && ` (${formatMinutes(typed)})`}
                    </span>
                  </div>
                  <small id={`regla-${key}-ayuda`}>
                    {help} Entre {min} y {max}. De fábrica: {factory}.
                  </small>
                </div>
              );
            })}
          </fieldset>
        ))}

        <ErrorNote message={error} />
        {notice && (
          <p className="aviso exito" role="status">
            {notice}
          </p>
        )}
        <div className="acciones">
          <button type="submit" className="boton grande" disabled={pending || !dirty}>
            Guardar reglas
          </button>
          {dirty && (
            <button type="button" className="boton secundario" onClick={() => setValues(asText(saved))}>
              Descartar cambios
            </button>
          )}
        </div>
      </form>
    </>
  );
}

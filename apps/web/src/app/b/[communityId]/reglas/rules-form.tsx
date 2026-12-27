'use client';

import { useState } from 'react';
import { ErrorNote } from '@/components/ui';
import { api, useSubmit } from '@/lib/client';
import { formatMinutes } from '@/lib/labels';
import type { AccessRuleKey, AccessRules, AccessRulesView, CurfewCategory, CurfewRules } from '@/lib/types';

const FIELDS: { key: AccessRuleKey; group: string; label: string; unit: string; help: string }[] = [
  {
    key: 'consultationTimeoutSeconds',
    group: 'Consulta a la UF',
    label: 'Espera antes de llamar por teléfono',
    unit: 'segundos',
    help: 'Cuánto espera la guardia la respuesta de la UF por el portal. Pasado ese tiempo, el puesto muestra los teléfonos para llamar.',
  },
  {
    key: 'consultationAnswerMinutes',
    group: 'Consulta a la UF',
    label: 'Tiempo para responder la consulta',
    unit: 'minutos',
    help: 'Cuánto tiene la UF para aprobar o rechazar desde el portal. Pasado ese tiempo, la guardia tiene que consultar de nuevo.',
  },
  {
    key: 'approvalValidMinutes',
    group: 'Consulta a la UF',
    label: 'Validez de una aprobación',
    unit: 'minutos',
    help: 'Durante cuánto sirve una aprobación para registrar el ingreso. Sirve para un solo ingreso.',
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
  {
    key: 'eventEarlyEntryMinutes',
    group: 'Eventos',
    label: 'Entrada a un evento antes de que empiece',
    unit: 'minutos',
    help: 'Desde cuánto antes del comienzo el puesto deja entrar a los invitados de la lista. Con 0, recién a la hora del evento.',
  },
  {
    key: 'rejectionHours',
    group: 'Consulta a la UF',
    label: 'Cuánto dura un rechazo',
    unit: 'horas',
    help: 'Durante ese tiempo, la misma visita rechazada por la UF no entra sin que el supervisor lo pase por alto.',
  },
  {
    key: 'parcelHistoryDays',
    group: 'Paquetes y seguros',
    label: 'Paquetes retirados a la vista del vecino',
    unit: 'días',
    help: 'Cuántos días ve el vecino en el portal los paquetes que ya salieron de la guardia.',
  },
  {
    key: 'insuranceNoticeDays',
    group: 'Paquetes y seguros',
    label: 'Aviso de un seguro o ART por vencer',
    unit: 'días',
    help: 'Con cuántos días de anticipación el inicio y el teléfono avisan que un seguro está por vencer.',
  },
  {
    key: 'movementPhotoDays',
    group: 'Datos guardados',
    label: 'Fotos del puesto guardadas',
    unit: 'días',
    help: 'Cuántos días se guardan las fotos que saca la guardia al registrar un ingreso. Después se borran solas; el ingreso queda, sin la foto.',
  },
];
const GROUPS = [...new Set(FIELDS.map((field) => field.group))];

const CURFEW_FIELDS: { key: CurfewCategory; label: string }[] = [
  { key: 'visit', label: 'Visitas' },
  { key: 'delivery', label: 'Delivery' },
  { key: 'service', label: 'Servicios' },
  { key: 'provider', label: 'Proveedores y personal de obra' },
  { key: 'employee', label: 'Empleados de las UF' },
];
const curfewText = (curfew: CurfewRules) =>
  Object.fromEntries(CURFEW_FIELDS.map(({ key }) => [key, curfew[key] ?? ''])) as Record<CurfewCategory, string>;

const asText = (rules: AccessRules) =>
  Object.fromEntries(Object.entries(rules).map(([key, value]) => [key, String(value)])) as Record<AccessRuleKey, string>;

export function RulesForm({ communityId, initial }: { communityId: string; initial: AccessRulesView }) {
  const [saved, setSaved] = useState(initial.rules);
  const [values, setValues] = useState(() => asText(initial.rules));
  const [savedCurfew, setSavedCurfew] = useState(initial.curfew);
  const [curfew, setCurfew] = useState(() => curfewText(initial.curfew));
  const [savedInsurance, setSavedInsurance] = useState(initial.requireInsurance);
  const [requireInsurance, setRequireInsurance] = useState(initial.requireInsurance);
  const [notice, setNotice] = useState<string | null>(null);
  const { pending, error, run } = useSubmit();
  const dirty =
    FIELDS.some(({ key }) => values[key] !== String(saved[key])) ||
    CURFEW_FIELDS.some(({ key }) => curfew[key] !== (savedCurfew[key] ?? '')) ||
    requireInsurance !== savedInsurance;

  const save = () =>
    run(async () => {
      setNotice(null);
      const rules = Object.fromEntries(FIELDS.map(({ key }) => [key, Number(values[key])]));
      const view = await api<AccessRulesView>('PUT', `/communities/${communityId}/access-rules`, {
        ...rules,
        curfew: Object.fromEntries(CURFEW_FIELDS.map(({ key }) => [key, curfew[key] || null])),
        requireInsurance,
      });
      setSaved(view.rules);
      setValues(asText(view.rules));
      setSavedCurfew(view.curfew);
      setCurfew(curfewText(view.curfew));
      setSavedInsurance(view.requireInsurance);
      setRequireInsurance(view.requireInsurance);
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

        <fieldset className="ficha reglas-grupo">
          <legend>Toque de queda</legend>
          <p className="ayuda">
            Desde qué hora no puede seguir adentro cada tipo de visita. Corre hasta las 6 de la mañana. Quien la pasa
            figura primero en «Adentro ahora» del puesto, marcado en rojo. Vacío, ese tipo no tiene toque de queda. A
            una persona del padrón se le puede poner una hora propia desde su ficha.
          </p>
          {CURFEW_FIELDS.map(({ key, label }) => (
            <div key={key} className="regla">
              <label htmlFor={`toque-${key}`}>{label}</label>
              <div className="regla-valor">
                <input
                  id={`toque-${key}`}
                  // Texto y no reloj: el selector de hora del navegador cambia según la computadora.
                  inputMode="numeric"
                  placeholder="20:00"
                  maxLength={5}
                  pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
                  title="Escribí la hora como 20:00"
                  value={curfew[key]}
                  onChange={(e) => {
                    setNotice(null);
                    setCurfew({ ...curfew, [key]: e.target.value });
                  }}
                  aria-describedby="toque-ayuda"
                />
                {curfew[key] && (
                  <button
                    type="button"
                    className="boton secundario chico"
                    onClick={() => setCurfew({ ...curfew, [key]: '' })}
                  >
                    Sin toque de queda
                  </button>
                )}
              </div>
            </div>
          ))}
          <small id="toque-ayuda">Entre las 12:00 y las 05:00. De fábrica: sin toque de queda.</small>
        </fieldset>

        <fieldset className="ficha reglas-grupo">
          <legend>Seguro o ART</legend>
          <label className="casilla">
            <input
              type="checkbox"
              checked={requireInsurance}
              onChange={(e) => {
                setNotice(null);
                setRequireInsurance(e.target.checked);
              }}
              aria-describedby="seguro-ayuda"
            />
            Empleados y proveedores del padrón sin seguro o ART al día no entran
          </label>
          <small id="seguro-ayuda">
            Sin marcar, el puesto ve que el seguro está vencido pero lo deja entrar. A los residentes y a los obreros de
            una obra no les toca: el obrero ya entra solo con su seguro vigente. De fábrica: sin marcar.
          </small>
        </fieldset>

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
            <button
              type="button"
              className="boton secundario"
              onClick={() => {
                setValues(asText(saved));
                setCurfew(curfewText(savedCurfew));
                setRequireInsurance(savedInsurance);
              }}
            >
              Descartar cambios
            </button>
          )}
        </div>
      </form>
    </>
  );
}

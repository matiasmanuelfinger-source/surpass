"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ErrorNote } from "@/components/ui";
import { api, useSubmit } from "@/lib/client";
import { REQUEST_CATEGORY_LABEL } from "@/lib/labels";
import type { RequestCategory } from "@/lib/types";

export type ResponseDeadlines = Record<RequestCategory, number | null>;

const hoursText = (h: number) =>
  h % 24 === 0
    ? `${h / 24} ${h === 24 ? "día" : "días"}`
    : `${h} ${h === 1 ? "hora" : "horas"}`;

/**
 * En cuántas horas hay que contestar cada tipo de pedido por primera vez. Pasado el plazo, el pedido
 * figura atrasado y avisa al teléfono. Lo cambia la administración; quien atiende pedidos lo lee.
 */
export function DeadlinesForm({
  communityId,
  hours,
  editable,
}: {
  communityId: string;
  hours: ResponseDeadlines;
  editable: boolean;
}) {
  const id = useId();
  const router = useRouter();
  const form = useSubmit();
  const [notice, setNotice] = useState<string | null>(null);
  const categories = Object.keys(REQUEST_CATEGORY_LABEL) as RequestCategory[];

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const sent: Record<string, number | null> = {};
    for (const c of categories) {
      const text = String(data.get(c) ?? "").trim();
      if (text === "") {
        sent[c] = null;
        continue;
      }
      const value = Number(text);
      if (!Number.isInteger(value)) {
        form.setError(
          `Escribí el plazo de «${REQUEST_CATEGORY_LABEL[c]}» en horas enteras, por ejemplo 48.`,
        );
        return;
      }
      sent[c] = value;
    }
    void form.run(async () => {
      setNotice(null);
      await api(
        "PUT",
        `/communities/${communityId}/requests/response-deadlines`,
        { hours: sent },
      );
      setNotice("Guardaste los plazos de respuesta.");
      router.refresh();
    });
  }

  if (!editable) {
    return (
      <section className="seccion" aria-labelledby={`${id}-titulo`}>
        <h2 id={`${id}-titulo`}>Plazos de respuesta</h2>
        <ul className="lista-simple">
          {categories.map((c) => (
            <li key={c}>
              {REQUEST_CATEGORY_LABEL[c]}:{" "}
              {hours[c] === null ? "sin plazo" : hoursText(hours[c])}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <form className="ficha" aria-labelledby={`${id}-titulo`} onSubmit={send}>
      <h2 id={`${id}-titulo`}>Plazos de respuesta</h2>
      <p className="ayuda">
        En cuántas horas hay que contestar por primera vez cada tipo de pedido.
        Pasado el plazo sin respuesta, el pedido figura atrasado y le avisa al
        teléfono a quien lo tiene asignado (o a todos los que atienden pedidos).
        Vacío, ese tipo no tiene plazo.
      </p>
      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <div className="ficha-campos">
        <div className="ficha-fila">
          {categories.map((c) => (
            <div className="campo mediano" key={c}>
              <label htmlFor={`${id}-${c}`}>
                {REQUEST_CATEGORY_LABEL[c]} (horas)
              </label>
              <input
                id={`${id}-${c}`}
                name={c}
                inputMode="numeric"
                placeholder="Sin plazo"
                defaultValue={hours[c] === null ? "" : String(hours[c])}
              />
            </div>
          ))}
        </div>
        <ErrorNote message={form.error} />
        <div className="acciones">
          <button type="submit" className="boton" disabled={form.pending}>
            {form.pending ? "Guardando…" : "Guardar los plazos"}
          </button>
        </div>
      </div>
    </form>
  );
}

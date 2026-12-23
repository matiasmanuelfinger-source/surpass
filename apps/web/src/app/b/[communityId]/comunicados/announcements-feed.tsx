"use client";

import { api } from "@/lib/client";
import { formatDayTime } from "@/lib/labels";
import { useLive } from "@/lib/live";
import type { AnnouncementFeed } from "@/lib/types";
import { AttachmentLink } from "./attachment";

/** Los comunicados cambian poco: alcanza con mirar una vez por minuto. */
const POLL_MS = 60_000;

/** Comunicados para el vecino. Abrir uno deja constancia de que lo leyó. */
export function AnnouncementsFeed({
  communityId,
  communityName,
  initial,
}: {
  communityId: string;
  communityName: string;
  initial: AnnouncementFeed;
}) {
  const base = `/communities/${communityId}/announcements`;
  const { data, stale, refresh } = useLive<AnnouncementFeed>(
    base,
    initial,
    POLL_MS,
  );

  async function opened(id: string) {
    // Si la constancia no llega a guardarse, el comunicado sigue figurando sin leer: se reintenta al volver a abrirlo.
    await api("POST", `${base}/${id}/read`).catch(() => undefined);
    await refresh();
  }

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Comunicados</h1>
          <p>
            Avisos de la administración de {communityName}, lo más nuevo
            primero.
            {data.unread > 0 && ` Tenés ${data.unread} sin leer.`}
          </p>
        </div>
      </div>

      {stale && (
        <p className="aviso nota" role="status">
          Sin conexión con el servidor. Lo que ves puede estar desactualizado.
        </p>
      )}

      {data.announcements.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hay comunicados</strong>
          Cuando la administración publique un aviso para los vecinos, aparece
          acá.
        </div>
      ) : (
        <ul className="comunicados" aria-label="Comunicados">
          {data.announcements.map((announcement) => (
            <li key={announcement.id}>
              <details
                className={`comunicado${announcement.readAt ? "" : " sin-leer"}`}
                onToggle={(event) => {
                  if (event.currentTarget.open && !announcement.readAt)
                    void opened(announcement.id);
                }}
              >
                <summary>
                  <span className="comunicado-titulo">
                    {announcement.title}
                  </span>
                  <span className="comunicado-datos">
                    <time dateTime={announcement.publishedAt}>
                      {formatDayTime(announcement.publishedAt)}
                    </time>
                    {!announcement.readAt && (
                      <span className="etiqueta dorada">Sin leer</span>
                    )}
                  </span>
                </summary>
                <p className="comunicado-texto">{announcement.body}</p>
                {announcement.attachment && (
                  <p className="comunicado-adjunto">
                    <AttachmentLink
                      href={`/api/backend${base}/${announcement.id}/attachment`}
                      attachment={announcement.attachment}
                    />
                  </p>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

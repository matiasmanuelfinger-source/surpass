"use client";

import { useId, useRef, useState } from "react";
import {
  dataUrlBytes,
  MAX_BYTES,
  photoToJpeg,
  readAsDataUrl,
  sizeText,
} from "@/components/insurance-documents";
import { AttachmentLink } from "./attachment";
import { ConfirmButton, ErrorNote, DayAndHour, NewItem } from "@/components/ui";
import { api, useSubmit } from "@/lib/client";
import {
  ANNOUNCEMENT_STATE_LABEL,
  argentinaLocalToIso,
  formatDayTime,
  readsText,
} from "@/lib/labels";
import { useLive } from "@/lib/live";
import type {
  AnnouncementManage,
  AnnouncementReads,
  ManagedAnnouncement,
} from "@/lib/types";

/** Las lecturas van llegando de a poco: alcanza con mirar cada 15 segundos. */
const POLL_MS = 15_000;

const STATE_TAG: Record<ManagedAnnouncement["state"], string> = {
  scheduled: "dorada",
  published: "verde",
  withdrawn: "",
};

function whenText(announcement: ManagedAnnouncement): string {
  if (announcement.withdrawn) {
    return `Lo retiró ${announcement.withdrawn.by} el ${formatDayTime(announcement.withdrawn.at)}. Los vecinos ya no lo ven.`;
  }
  return announcement.state === "scheduled"
    ? `Sale el ${formatDayTime(announcement.publishAt)}. Lo programó ${announcement.authorName}.`
    : `Lo publicó ${announcement.authorName} el ${formatDayTime(announcement.publishAt)}.`;
}

const lotsText = (lots: string[]) =>
  lots.length === 0 ? "Sin UF vigente" : `UF ${lots.join(", ")}`;

/** Quién leyó un comunicado y quién todavía no. Se pide al abrirlo. */
function Reads({ reads }: { reads: AnnouncementReads }) {
  return (
    <div className="lecturas">
      <div>
        <h4>Lo leyeron ({reads.readers.length})</h4>
        {reads.readers.length === 0 ? (
          <p className="apagado">Nadie todavía.</p>
        ) : (
          <ul>
            {reads.readers.map((reader, index) => (
              <li key={`${reader.name}-${index}`}>
                <strong>{reader.name}</strong>
                <span className="apagado">
                  {lotsText(reader.lots)} · {formatDayTime(reader.readAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4>Todavía no ({reads.pending.length})</h4>
        {reads.pending.length === 0 ? (
          <p className="apagado">No falta nadie.</p>
        ) : (
          <ul>
            {reads.pending.map((person, index) => (
              <li key={`${person.name}-${index}`}>
                <strong>{person.name}</strong>
                <span className="apagado">{lotsText(person.lots)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function AnnouncementsAdmin({
  communityId,
  initial,
}: {
  communityId: string;
  initial: AnnouncementManage;
}) {
  const id = useId();
  const base = `/communities/${communityId}/announcements`;
  const { data, stale, refresh } = useLive<AnnouncementManage>(
    `${base}/manage`,
    initial,
    POLL_MS,
  );
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [when, setWhen] = useState<"now" | "later">("now");
  const [date, setDate] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [reads, setReads] = useState<{
    id: string;
    data: AnnouncementReads;
  } | null>(null);
  const [file, setFile] = useState<{ dataUrl: string; name: string } | null>(
    null,
  );
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const form = useSubmit();

  async function pick(picked: File | undefined) {
    setFileError(null);
    setFile(null);
    if (!picked) return;
    try {
      const pdf = picked.type === "application/pdf";
      const dataUrl = pdf
        ? await readAsDataUrl(picked)
        : await photoToJpeg(picked);
      if (dataUrlBytes(dataUrl) > MAX_BYTES) {
        setFileError(
          "El archivo pesa más de 2 MB. Guardalo con menos calidad o partilo en dos.",
        );
      } else {
        setFile({
          dataUrl,
          name: pdf
            ? picked.name
            : picked.name.replace(/\.[^.]+$/, "") + ".jpg",
        });
      }
    } catch {
      setFileError("Ese archivo no se puede usar. Subí un PDF o una foto.");
    }
  }
  const action = useSubmit();

  const publish = () =>
    form.run(async () => {
      setNotice(null);
      const publishAt =
        when === "later" ? argentinaLocalToIso(date) : undefined;
      if (publishAt === null)
        throw new Error("Elegí el día y la hora en que tiene que salir.");
      const attached = file ? { file: file.dataUrl, fileName: file.name } : {};
      const made = await api<ManagedAnnouncement>("POST", base, {
        title,
        body,
        publishAt,
        ...attached,
      });
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setTitle("");
      setBody("");
      setWhen("now");
      setDate("");
      setNotice(
        made.state === "scheduled"
          ? `Comunicado programado: los vecinos lo ven desde el ${formatDayTime(made.publishAt)}.`
          : "Comunicado publicado: los vecinos ya lo ven en el portal.",
      );
      await refresh();
    });

  const withdraw = (announcement: ManagedAnnouncement) =>
    action.run(async () => {
      setNotice(null);
      await api("POST", `${base}/${announcement.id}/withdraw`);
      setNotice(`Se retiró «${announcement.title}». Los vecinos ya no lo ven.`);
      await refresh();
    });

  const toggleReads = (announcement: ManagedAnnouncement) =>
    action.run(async () => {
      if (reads?.id === announcement.id) return setReads(null);
      setReads({
        id: announcement.id,
        data: await api<AnnouncementReads>(
          "GET",
          `${base}/${announcement.id}/reads`,
        ),
      });
    });

  return (
    <>
      <div className="encabezado">
        <div>
          <h1>Comunicados</h1>
          <p>
            Avisos de la administración para los vecinos. Los leen en el portal
            y queda constancia de quién lo abrió.
          </p>
        </div>
      </div>

      <NewItem label="Nuevo comunicado" open={data.announcements.length === 0}>
        <form
          className="ficha comunicado-nuevo"
          aria-labelledby={`${id}-titulo`}
          onSubmit={(event) => {
            event.preventDefault();
            void publish();
          }}
        >
          <h2 id={`${id}-titulo`}>Nuevo comunicado</h2>
          <p className="apagado">
            Una vez publicado no se edita: si tiene un error, retiralo y publicá
            otro. Así nadie lee dos versiones distintas.
          </p>
          <div className="ficha-campos">
            <div className="campo">
              <label htmlFor={`${id}-asunto`}>Título</label>
              <input
                id={`${id}-asunto`}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                required
              />
            </div>
            <div className="campo">
              <label htmlFor={`${id}-texto`}>Texto</label>
              <textarea
                id={`${id}-texto`}
                rows={6}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                maxLength={5000}
                required
              />
            </div>
            <div className="campo">
              <label htmlFor={`${id}-adjunto`}>Adjunto (opcional)</label>
              <input
                id={`${id}-adjunto`}
                ref={fileInput}
                type="file"
                accept="application/pdf,image/*"
                aria-describedby={`${id}-adjunto-ayuda`}
                onChange={(e) => void pick(e.target.files?.[0])}
              />
              <small id={`${id}-adjunto-ayuda`}>
                {file
                  ? `Listo: ${file.name} (${sizeText(dataUrlBytes(file.dataUrl))}).`
                  : "Un PDF o una foto, hasta 2 MB."}
              </small>
              <ErrorNote message={fileError} />
            </div>
            <fieldset className="opciones">
              <legend>Cuándo sale</legend>
              <label>
                <input
                  type="radio"
                  name={`${id}-cuando`}
                  checked={when === "now"}
                  onChange={() => setWhen("now")}
                />
                Ahora
              </label>
              <label>
                <input
                  type="radio"
                  name={`${id}-cuando`}
                  checked={when === "later"}
                  onChange={() => setWhen("later")}
                />
                Más adelante
              </label>
            </fieldset>
            {when === "later" && (
              <DayAndHour
                label="Día y hora en que sale"
                value={date}
                onChange={setDate}
                hint="Hora de Argentina."
              />
            )}
            <ErrorNote message={form.error} />
            <div className="acciones">
              <button
                type="submit"
                className="boton grande"
                disabled={form.pending}
              >
                {when === "later" ? "Programar comunicado" : "Publicar ahora"}
              </button>
            </div>
          </div>
        </form>
      </NewItem>

      {notice && (
        <p className="aviso exito" role="status">
          {notice}
        </p>
      )}
      <ErrorNote message={action.error} />
      {stale && (
        <p className="aviso nota" role="status">
          Sin conexión con el servidor. Lo que ves puede estar desactualizado.
        </p>
      )}

      {data.announcements.length === 0 ? (
        <div className="vacio">
          <strong>Todavía no hay comunicados</strong>
          El primero que publiques aparece acá, con la cuenta de cuántos vecinos
          lo leyeron.
        </div>
      ) : (
        <ul className="comunicados" aria-label="Comunicados">
          {data.announcements.map((announcement) => {
            const open = reads?.id === announcement.id;
            return (
              <li
                key={announcement.id}
                className={`comunicado ${announcement.state}`}
              >
                <div className="comunicado-cabeza">
                  <h3>{announcement.title}</h3>
                  <span className={`etiqueta ${STATE_TAG[announcement.state]}`}>
                    {ANNOUNCEMENT_STATE_LABEL[announcement.state]}
                  </span>
                </div>
                <p className="apagado">{whenText(announcement)}</p>
                <p className="comunicado-texto">{announcement.body}</p>
                {announcement.attachment && (
                  <p className="comunicado-adjunto">
                    <AttachmentLink
                      href={`/api/backend${base}/${announcement.id}/attachment`}
                      attachment={announcement.attachment}
                    />
                  </p>
                )}
                <div className="comunicado-pie">
                  <span>
                    {announcement.state === "scheduled"
                      ? "Todavía no salió."
                      : `${readsText(announcement.reads, data.audience)}.`}
                  </span>
                  <span className="acciones">
                    {announcement.state !== "scheduled" && (
                      <button
                        type="button"
                        className="boton chico secundario"
                        aria-expanded={open}
                        disabled={action.pending}
                        onClick={() => toggleReads(announcement)}
                      >
                        {open ? "Ocultar quién lo leyó" : "Ver quién lo leyó"}
                      </button>
                    )}
                    {!announcement.withdrawn && (
                      <ConfirmButton
                        label={
                          announcement.state === "scheduled"
                            ? "Cancelar el envío"
                            : "Retirar"
                        }
                        confirmLabel={
                          announcement.state === "scheduled"
                            ? "Sí, que no salga"
                            : "Sí, retirarlo"
                        }
                        disabled={action.pending}
                        onConfirm={() => withdraw(announcement)}
                      />
                    )}
                  </span>
                </div>
                {open && reads && <Reads reads={reads.data} />}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

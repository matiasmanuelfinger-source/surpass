/**
 * Eventos con lista de invitados: leer la lista tal como la escribe o la pega el residente, y el
 * mensaje para avisarles por WhatsApp. Si un invitado puede entrar lo decide la API.
 */

export interface GuestLine {
  fullName: string;
  documentNumber: string | null;
}

/** Un número de lista al principio del renglón: "1.", "12)" o "3 -". */
const LIST_NUMBER = /^\d{1,3}\s*[.)-]\s+/;
/** Lo que separa el nombre del documento: espacios, comas, punto y coma, guiones o la palabra DNI. */
const SEPARATOR = /[\s,;:-]+(?:dni[\s:.]*)?$/i;

/**
 * Una persona por renglón: el nombre y, si está, el documento al final ("Ana Gómez 30.111.222",
 * "Caro Díaz, DNI 28123456"). El documento se reconoce por tener al menos cinco cifras.
 */
export function parseGuestList(text: string): GuestLine[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(LIST_NUMBER, ''))
    .filter((line) => line !== '')
    .map((line) => {
      const match = /^(.*?)[\s,;:-]+([0-9A-Za-z.]+)$/.exec(line);
      if (match) {
        const candidate = match[2].replace(/\./g, '').toUpperCase();
        const name = match[1].replace(SEPARATOR, '').trim();
        if (/^[0-9A-Z]{5,15}$/.test(candidate) && (candidate.match(/\d/g) ?? []).length >= 5 && name !== '') {
          return { fullName: name, documentNumber: candidate };
        }
      }
      return { fullName: line, documentNumber: null };
    });
}

const weekdayFormat = new Intl.DateTimeFormat('es-AR', { weekday: 'long', timeZone: 'UTC' });

/** "2026-12-19" se lee "sábado 19/12". */
export function eventDayText(date: string): string {
  const [, month, day] = date.split('-');
  return `${weekdayFormat.format(new Date(`${date}T12:00:00Z`))} ${day}/${month}`;
}

/** Mensaje para mandar desde el WhatsApp de quien invita: qué, cuándo, dónde y qué hacer en la guardia. */
export function inviteMessage(
  event: { title: string; date: string; timeFrom: string; timeUntil: string; lotCode: string },
  communityName: string,
): string {
  return (
    `Te espero en ${event.title}, el ${eventDayText(event.date)} de ${event.timeFrom} a ${event.timeUntil}, ` +
    `en ${communityName} (UF ${event.lotCode}). Estás en la lista: en la guardia decí tu nombre y mostrá tu DNI.`
  );
}

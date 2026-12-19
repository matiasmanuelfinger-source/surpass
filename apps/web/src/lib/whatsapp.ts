/**
 * Abrir WhatsApp con un mensaje listo, sin ninguna API: el mensaje sale del WhatsApp de quien
 * toca el botón (la administración, la guardia o el vecino), que lo revisa antes de mandarlo.
 */

/**
 * Número de un celular argentino como lo pide WhatsApp (54 9, código de área y número), a partir
 * del teléfono escrito como venga: con 0 y 15, con +54, con espacios o guiones. Si no alcanza
 * para saber el código de área, devuelve null.
 */
export function whatsappNumber(phone: string | null): string | null {
  let digits = (phone ?? '').replace(/\D/g, '');
  if (digits.startsWith('549') && digits.length === 13) return digits;
  if (digits.startsWith('54') && digits.length === 12) return `549${digits.slice(2)}`;
  digits = digits.replace(/^0/, '');
  // El 15 va después del código de área, que tiene de 2 a 4 cifras.
  if (digits.length === 12) {
    const area = [2, 3, 4].find((n) => digits.slice(n, n + 2) === '15');
    if (area !== undefined) digits = digits.slice(0, area) + digits.slice(area + 2);
  }
  return digits.length === 10 ? `549${digits}` : null;
}

/** Enlace que abre el chat de esa persona, o WhatsApp para elegir a quién, con el texto escrito. */
export function whatsappLink(phone: string | null, text: string): string {
  return `https://wa.me/${whatsappNumber(phone) ?? ''}?text=${encodeURIComponent(text)}`;
}

/** Mensaje con el enlace de activación o de cambio de contraseña, para mandarlo desde el panel. */
export function linkMessage(kind: 'activation' | 'reset', fullName: string, communityName: string, url: string): string {
  return kind === 'activation'
    ? `Hola ${fullName}, te damos acceso a SurPass en ${communityName}. Abrí este enlace para elegir tu contraseña. Sirve una sola vez: ${url}`
    : `Hola ${fullName}, este es el enlace para elegir una contraseña nueva en SurPass (${communityName}). Sirve una sola vez y vence en 24 horas: ${url}`;
}

/** Aviso de la guardia al vecino: llegó un paquete y está esperándolo. */
export function parcelMessage(
  fullName: string,
  communityName: string,
  parcel: { recipientName: string; carrier: string | null; pieces: number; guardPostName: string },
): string {
  const from = parcel.carrier ? ` de ${parcel.carrier}` : '';
  const pieces = parcel.pieces > 1 ? ` (${parcel.pieces} bultos)` : '';
  return `Hola ${fullName}, llegó un paquete${from} para ${parcel.recipientName}${pieces}. Está en la guardia de ${communityName} (${parcel.guardPostName}): pasá a retirarlo cuando puedas.`;
}

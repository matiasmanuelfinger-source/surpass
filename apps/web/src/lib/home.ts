import { formatMoney } from './labels';
import type {
  AnnouncementSummary,
  PaymentReport,
  Emergency,
  ExpiringInsurance,
  FeeAccount,
  FeeBalance,
  Infraction,
  InsideEntry,
  OwnFacePhoto,
  Parcel,
  PatrolSlot,
  Poll,
  ServiceRequest,
  Work,
} from './types';

/** Una tarjeta del inicio: un número o un estado, una línea que lo explica y adónde ir a verlo. */
export interface HomeCard {
  title: string;
  value: string;
  detail: string;
  href: string;
  /** Hay algo que hacer: la tarjeta se destaca y va primero. */
  attention: boolean;
}

/** Lo que pide atención va primero; el resto queda en el orden en que se armó. */
const attentionFirst = (cards: HomeCard[]) => [
  ...cards.filter((c) => c.attention),
  ...cards.filter((c) => !c.attention),
];

const isOpenRequest = (r: ServiceRequest) => r.status === 'open' || r.status === 'in_progress';

/** Una votación en la que a esta persona le falta votar: por ella, o por alguna de sus UF. */
const missingVote = (p: Poll) =>
  p.status === 'open' && (p.myLots ? p.myLots.some((lot) => !lot.voted) : p.voted === false);

/**
 * Inicio del vecino. Cada dato llega solo si su rol lo puede leer y la API respondió: lo que falta no
 * arma tarjeta, así una sección caída no deja sin inicio.
 */
export function residentCards(
  base: string,
  data: {
    parcels?: Parcel[];
    accounts?: FeeAccount[];
    polls?: Poll[];
    unread?: AnnouncementSummary;
    requests?: ServiceRequest[];
    facePhoto?: OwnFacePhoto;
  },
): HomeCard[] {
  const cards: HomeCard[] = [];
  if (data.parcels) {
    const waiting = data.parcels.filter((p) => p.state === 'waiting').length;
    cards.push({
      title: 'Paquetes en la guardia',
      value: String(waiting),
      detail: waiting === 0 ? 'No tenés paquetes esperando.' : 'Pasá a retirarlos por la guardia.',
      href: `${base}/mis-paquetes`,
      attention: waiting > 0,
    });
  }
  if (data.accounts) {
    const balance = data.accounts.reduce((sum, a) => sum + a.balance, 0);
    cards.push({
      title: 'Expensas',
      value: balance > 0 ? formatMoney(balance) : 'Al día',
      detail:
        balance > 0
          ? 'Saldo de tu cuenta.'
          : balance < 0
            ? `Saldo a favor de ${formatMoney(-balance)}.`
            : 'No tenés saldo pendiente.',
      href: `${base}/expensas`,
      attention: false,
    });
  }
  if (data.polls) {
    const open = data.polls.filter((p) => p.status === 'open');
    const missing = open.filter(missingVote).length;
    cards.push({
      title: 'Votaciones abiertas',
      value: String(open.length),
      detail:
        missing > 0
          ? `Te falta votar en ${missing}.`
          : open.length > 0
            ? 'Ya votaste en todas.'
            : 'No hay nada para votar.',
      href: `${base}/votaciones`,
      attention: missing > 0,
    });
  }
  if (data.unread && data.unread.unread > 0) {
    cards.push({
      title: 'Comunicados sin leer',
      value: String(data.unread.unread),
      detail: data.unread.latest?.readAt === null ? `«${data.unread.latest.title}»` : 'Pasá a leerlos.',
      href: `${base}/comunicados`,
      attention: true,
    });
  }
  if (data.requests) {
    const open = data.requests.filter(isOpenRequest).length;
    cards.push({
      title: 'Pedidos abiertos',
      value: String(open),
      detail: open === 0 ? 'No tenés pedidos sin resolver.' : 'La administración te contesta ahí.',
      href: `${base}/pedidos`,
      attention: false,
    });
  }
  if (data.facePhoto?.canUpload) {
    cards.push({
      title: 'Tu foto para el facial',
      value: 'Falta',
      detail: 'Cargala para entrar sin esperar en la guardia.',
      href: `${base}/mi-foto`,
      attention: true,
    });
  }
  return attentionFirst(cards);
}

/** Inicio de la administración y del personal: lo pendiente del barrio, según lo que cada rol ve. */
export function staffCards(
  base: string,
  data: {
    inside?: InsideEntry[];
    emergencies?: Emergency[];
    requests?: ServiceRequest[];
    infractions?: Infraction[];
    parcels?: Parcel[];
    balances?: FeeBalance[];
    paymentReports?: PaymentReport[];
    works?: Work[];
    polls?: Poll[];
    insurance?: ExpiringInsurance[];
    patrolSlots?: PatrolSlot[];
  },
): HomeCard[] {
  const cards: HomeCard[] = [];
  if (data.inside) {
    const late = data.inside.filter((e) => e.overdue || e.pastCurfew).length;
    cards.push({
      title: 'Adentro ahora',
      value: String(data.inside.length),
      detail:
        late === 0
          ? 'Nadie excedido.'
          : `${late} ${late === 1 ? 'pasó' : 'pasaron'} su permanencia o el toque de queda.`,
      href: `${base}/inicio#adentro`,
      attention: late > 0,
    });
  }
  if (data.emergencies) {
    const open = data.emergencies.filter((e) => e.state !== 'closed').length;
    cards.push({
      title: 'Emergencias abiertas',
      value: String(open),
      detail: open === 0 ? 'Ninguna en curso.' : 'La guardia las está atendiendo.',
      href: `${base}/emergencias`,
      attention: open > 0,
    });
  }
  if (data.requests) {
    const open = data.requests.filter(isOpenRequest).length;
    cards.push({
      title: 'Pedidos sin resolver',
      value: String(open),
      detail: open === 0 ? 'La bandeja está al día.' : 'Esperan respuesta de la administración.',
      href: `${base}/pedidos`,
      attention: open > 0,
    });
  }
  if (data.infractions) {
    const pending = data.infractions.filter((i) => i.status === 'pending' || i.status === 'appealed').length;
    cards.push({
      title: 'Actas sin resolver',
      value: String(pending),
      detail: pending === 0 ? 'No hay actas pendientes.' : 'Esperan multa, apercibimiento o anulación.',
      href: `${base}/infracciones`,
      attention: pending > 0,
    });
  }
  if (data.parcels) {
    const waiting = data.parcels.filter((p) => p.state === 'waiting').length;
    cards.push({
      title: 'Paquetes en la guardia',
      value: String(waiting),
      detail: waiting === 0 ? 'No hay paquetes esperando.' : 'Esperan que los retiren.',
      href: `${base}/paquetes`,
      attention: false,
    });
  }
  if (data.balances) {
    const owing = data.balances.filter((b) => b.balance > 0);
    const total = owing.reduce((sum, b) => sum + b.balance, 0);
    cards.push({
      title: 'Expensas por cobrar',
      value: formatMoney(total),
      detail: owing.length === 0 ? 'Todas las UF al día.' : `${owing.length} UF con saldo.`,
      href: `${base}/expensas`,
      attention: false,
    });
  }
  if (data.paymentReports) {
    const pending = data.paymentReports.filter((r) => r.state === 'pending').length;
    cards.push({
      title: 'Pagos informados para revisar',
      value: String(pending),
      detail:
        pending === 0
          ? 'No hay pagos para revisar.'
          : `${pending === 1 ? 'Un vecino informó un pago' : 'Los vecinos informaron pagos'} con comprobante.`,
      href: `${base}/expensas?vista=informados`,
      attention: pending > 0,
    });
  }
  if (data.works) {
    const active = data.works.filter((w) => w.state === 'active').length;
    const upcoming = data.works.filter((w) => w.state === 'upcoming').length;
    cards.push({
      title: 'Obras en curso',
      value: String(active),
      detail: upcoming === 0 ? 'Ninguna por empezar.' : `${upcoming} por empezar.`,
      href: `${base}/obras`,
      attention: false,
    });
  }
  if (data.polls) {
    const open = data.polls.filter((p) => p.status === 'open').length;
    cards.push({
      title: 'Votaciones abiertas',
      value: String(open),
      detail: open === 0 ? 'Ninguna abierta.' : 'Se ven en vivo.',
      href: `${base}/votaciones`,
      attention: false,
    });
  }
  if (data.patrolSlots && data.patrolSlots.length > 0) {
    const done = data.patrolSlots.filter((s) => s.state === 'done').length;
    const missed = data.patrolSlots.filter((s) => s.state === 'missed').length;
    cards.push({
      title: 'Rondas de hoy',
      value: `${done} de ${data.patrolSlots.length}`,
      detail: missed === 0 ? 'Ninguna sin hacer.' : `${missed} ${missed === 1 ? 'no se hizo' : 'no se hicieron'}.`,
      href: `${base}/rondas`,
      attention: missed > 0,
    });
  }
  if (data.insurance && data.insurance.length > 0) {
    const expired = data.insurance.filter((i) => i.expired).length;
    const soon = data.insurance.length - expired;
    const parts = [
      ...(expired > 0 ? [`${expired} ${expired === 1 ? 'vencido' : 'vencidos'}`] : []),
      ...(soon > 0 ? [`${soon} por vencer en 15 días`] : []),
    ];
    cards.push({
      title: 'Seguros por vencer',
      value: String(data.insurance.length),
      detail: `${parts.join(' y ')}.`,
      href: `${base}/inicio#seguros`,
      attention: true,
    });
  }
  return attentionFirst(cards);
}

/** Cuándo vence o venció un seguro, contado en días desde hoy. */
export function insuranceDue(daysLeft: number): string {
  if (daysLeft === -1) return 'Venció ayer';
  if (daysLeft < 0) return `Venció hace ${-daysLeft} días`;
  if (daysLeft === 0) return 'Vence hoy';
  if (daysLeft === 1) return 'Vence mañana';
  return `Vence en ${daysLeft} días`;
}

export interface NavLink {
  href: string;
  label: string;
  /** Título del grupo en el menú; vacío para lo que va arriba de todo, sin título. */
  group: string;
}

/** Con más de esta cantidad de secciones, el menú se parte en grupos con título. */
const GROUP_FROM = 10;

/** Arma el menú: una sola lista si es corto, o grupos en el orden en que aparece cada uno. */
export function groupLinks(links: NavLink[]): { title: string | null; links: NavLink[] }[] {
  if (links.length < GROUP_FROM) return [{ title: null, links }];
  const groups: { title: string | null; links: NavLink[] }[] = [];
  for (const link of links) {
    const title = link.group || null;
    const group = groups.find((g) => g.title === title);
    if (group) group.links.push(link);
    else groups.push({ title, links: [link] });
  }
  // Lo que no tiene grupo va siempre arriba.
  return [...groups.filter((g) => g.title === null), ...groups.filter((g) => g.title !== null)];
}

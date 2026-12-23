import { groupLinks, insuranceDue, residentCards, staffCards } from '../src/lib/home';
import type { FeeAccount, InsideEntry, Parcel, Poll, ServiceRequest } from '../src/lib/types';

const base = '/b/b1';
const parcel = (state: Parcel['state']) => ({ id: state, state }) as Parcel;
const poll = (over: Partial<Poll>) => ({ id: 'p', status: 'open', voted: false, myLots: null, ...over }) as Poll;
const request = (status: ServiceRequest['status']) => ({ id: status, status }) as ServiceRequest;

describe('inicio del vecino: lo que tiene que mirar hoy', () => {
  test('cuenta los paquetes que lo esperan y avisa que pase a retirarlos', () => {
    const [card] = residentCards(base, { parcels: [parcel('waiting'), parcel('waiting'), parcel('picked_up')] });
    expect(card).toMatchObject({ title: 'Paquetes en la guardia', value: '2', href: `${base}/mis-paquetes` });
    expect(card.attention).toBe(true);
  });

  test('sin paquetes, la tarjeta lo dice y no llama la atención', () => {
    const [card] = residentCards(base, { parcels: [] });
    expect(card).toMatchObject({ value: '0', detail: 'No tenés paquetes esperando.', attention: false });
  });

  test('el saldo de las expensas suma todas sus UF y no se pinta como deuda', () => {
    const accounts = [{ balance: 85000 }, { balance: 1234.5 }] as FeeAccount[];
    const [card] = residentCards(base, { accounts });
    expect(card).toMatchObject({ title: 'Expensas', value: '$ 86.234,50', detail: 'Saldo de tu cuenta.' });
    expect(card.attention).toBe(false);
    expect(residentCards(base, { accounts: [{ balance: 0 }] as FeeAccount[] })[0].value).toBe('Al día');
    expect(residentCards(base, { accounts: [{ balance: -500 }] as FeeAccount[] })[0]).toMatchObject({
      value: 'Al día',
      detail: 'Saldo a favor de $ 500,00.',
    });
  });

  test('una votación abierta en la que le falta votar pide atención; una cerrada o ya votada, no', () => {
    const polls = [
      poll({ id: 'a' }),
      poll({ id: 'b', voted: true }),
      poll({ id: 'c', status: 'closed' }),
      poll({ id: 'd', kind: 'per_unit', myLots: [{ lotId: 'l', code: '12', voted: false }] }),
    ];
    const [card] = residentCards(base, { polls });
    expect(card).toMatchObject({ title: 'Votaciones abiertas', value: '3', attention: true });
    expect(card.detail).toBe('Te falta votar en 2.');
  });

  test('los comunicados sin leer muestran el último por su título', () => {
    const [card] = residentCards(base, {
      unread: { unread: 1, latest: { id: 'x', title: 'Corte de agua', publishedAt: '', readAt: null } },
    });
    expect(card).toMatchObject({
      title: 'Comunicados sin leer',
      value: '1',
      detail: '«Corte de agua»',
      attention: true,
    });
  });

  test('los pedidos abiertos son los que no se resolvieron ni se rechazaron', () => {
    const [card] = residentCards(base, {
      requests: [request('open'), request('in_progress'), request('resolved'), request('rejected')],
    });
    expect(card).toMatchObject({ title: 'Pedidos abiertos', value: '2', attention: false });
  });

  test('la foto para el facial aparece solo mientras la puede cargar', () => {
    expect(residentCards(base, { facePhoto: { canUpload: false } as never })).toEqual([]);
    const [card] = residentCards(base, { facePhoto: { canUpload: true } as never });
    expect(card).toMatchObject({ title: 'Tu foto para el facial', value: 'Falta', href: `${base}/mi-foto` });
  });

  test('lo que pide atención va primero y lo que no se pudo leer no aparece', () => {
    const cards = residentCards(base, {
      parcels: [],
      accounts: undefined,
      unread: { unread: 3, latest: null },
    });
    expect(cards.map((c) => c.title)).toEqual(['Comunicados sin leer', 'Paquetes en la guardia']);
  });
});

describe('inicio de la administración: lo pendiente del barrio', () => {
  const inside = (over: Partial<InsideEntry>) => ({ overdue: false, pastCurfew: false, ...over }) as InsideEntry;

  test('adentro ahora avisa quién pasó su permanencia o el toque de queda', () => {
    const [card] = staffCards(base, { inside: [inside({}), inside({ overdue: true }), inside({ pastCurfew: true })] });
    expect(card).toMatchObject({ title: 'Adentro ahora', value: '3', attention: true });
    expect(card.detail).toBe('2 pasaron su permanencia o el toque de queda.');
    expect(staffCards(base, { inside: [inside({})] })[0]).toMatchObject({
      detail: 'Nadie excedido.',
      attention: false,
    });
  });

  test('las emergencias abiertas van primero', () => {
    const cards = staffCards(base, {
      inside: [],
      emergencies: [{ state: 'open' }, { state: 'attending' }, { state: 'closed' }] as never,
    });
    expect(cards[0]).toMatchObject({ title: 'Emergencias abiertas', value: '2', attention: true });
  });

  test('pedidos, actas y paquetes cuentan lo pendiente', () => {
    const cards = staffCards(base, {
      requests: [request('open'), request('in_progress')],
      infractions: [{ status: 'pending' }, { status: 'appealed' }, { status: 'fined' }] as never,
      parcels: [parcel('waiting')],
    });
    expect(cards.map((c) => [c.title, c.value])).toEqual([
      ['Pedidos sin resolver', '2'],
      ['Actas sin resolver', '2'],
      ['Paquetes en la guardia', '1'],
    ]);
  });

  test('la deuda de expensas suma solo lo que se debe', () => {
    const [card] = staffCards(base, {
      balances: [{ balance: 1000 }, { balance: 500.5 }, { balance: -200 }, { balance: 0 }] as never,
    });
    expect(card).toMatchObject({ title: 'Expensas por cobrar', value: '$ 1.500,50', detail: '2 UF con saldo.' });
  });

  test('los pagos que informaron los vecinos piden revisión', () => {
    const reports = [{ state: 'pending' }, { state: 'pending' }, { state: 'accepted' }] as never;
    const [card] = staffCards(base, { paymentReports: reports });
    expect(card).toMatchObject({
      title: 'Pagos informados para revisar',
      value: '2',
      href: `${base}/expensas?vista=informados`,
      attention: true,
    });
    const [none] = staffCards(base, { paymentReports: [{ state: 'rejected' }] as never });
    expect(none).toMatchObject({ value: '0', detail: 'No hay pagos para revisar.', attention: false });
  });

  test('obras en curso y votaciones abiertas', () => {
    const cards = staffCards(base, {
      works: [{ state: 'active' }, { state: 'upcoming' }, { state: 'closed' }] as never,
      polls: [poll({}), poll({ status: 'closed' })],
    });
    expect(cards.map((c) => [c.title, c.value, c.detail])).toEqual([
      ['Obras en curso', '1', '1 por empezar.'],
      ['Votaciones abiertas', '1', 'Se ven en vivo.'],
    ]);
  });
});

describe('seguros por vencer', () => {
  const item = (expired: boolean, daysLeft: number) => ({ kind: 'worker', expired, daysLeft }) as never;

  test('sin nada por vencer no hay tarjeta', () => {
    expect(staffCards(base, { insurance: [] })).toEqual([]);
  });

  test('cuenta los vencidos y los que vencen pronto, y pide atención', () => {
    const [card] = staffCards(base, { insurance: [item(true, -2), item(false, 3), item(false, 12)] });
    expect(card).toEqual({
      title: 'Seguros por vencer',
      value: '3',
      detail: '1 vencido y 2 por vencer en 15 días.',
      href: `${base}/inicio#seguros`,
      attention: true,
    });
  });

  test('sin vencidos lo dice solo con los que vencen', () => {
    expect(staffCards(base, { insurance: [item(false, 1)] })[0].detail).toBe('1 por vencer en 15 días.');
    expect(staffCards(base, { insurance: [item(true, -1), item(true, -9)] })[0].detail).toBe('2 vencidos.');
  });
});

describe('rondas programadas de hoy', () => {
  const slot = (state: string) => ({ state }) as never;

  test('sin rondas programadas no hay tarjeta', () => {
    expect(staffCards(base, { patrolSlots: [] })).toEqual([]);
  });

  test('cuenta las hechas y avisa las que no se hicieron', () => {
    const [card] = staffCards(base, {
      patrolSlots: [slot('done'), slot('missed'), slot('missed'), slot('in_progress'), slot('upcoming')],
    });
    expect(card).toEqual({
      title: 'Rondas de hoy',
      value: '1 de 5',
      detail: '2 no se hicieron.',
      href: `${base}/rondas`,
      attention: true,
    });
    expect(staffCards(base, { patrolSlots: [slot('missed')] })[0].detail).toBe('1 no se hizo.');
  });

  test('sin faltas no pide atención', () => {
    expect(staffCards(base, { patrolSlots: [slot('done'), slot('upcoming')] })[0]).toMatchObject({
      detail: 'Ninguna sin hacer.',
      attention: false,
    });
  });
});

describe('cuándo vence un seguro', () => {
  test.each([
    [-1, 'Venció ayer'],
    [-5, 'Venció hace 5 días'],
    [0, 'Vence hoy'],
    [1, 'Vence mañana'],
    [9, 'Vence en 9 días'],
  ])('%i días: %s', (days, text) => {
    expect(insuranceDue(days)).toBe(text);
  });
});

describe('menú agrupado', () => {
  const link = (label: string, group: string) => ({ href: `/${label}`, label, group });

  test('con pocas secciones, una sola lista sin títulos', () => {
    const links = [link('Inicio', ''), link('Invitaciones', 'Visitas'), link('Expensas', 'Mi UF')];
    expect(groupLinks(links)).toEqual([{ title: null, links }]);
  });

  test('con muchas, cada grupo con su título, en el orden en que aparece por primera vez', () => {
    const links = [
      link('Inicio', ''),
      link('Movimientos', 'Seguridad'),
      link('Padrón', 'Vecinos'),
      link('Paquetes', 'Seguridad'),
      link('Usuarios', 'Configuración'),
      link('Expensas', 'Vecinos'),
      link('Rondas', 'Seguridad'),
      link('Reglas', 'Configuración'),
      link('Comunicados', 'Vecinos'),
      link('Auditoría', 'Configuración'),
    ];
    const groups = groupLinks(links);
    expect(groups.map((g) => [g.title, g.links.map((l) => l.label)])).toEqual([
      [null, ['Inicio']],
      ['Seguridad', ['Movimientos', 'Paquetes', 'Rondas']],
      ['Vecinos', ['Padrón', 'Expensas', 'Comunicados']],
      ['Configuración', ['Usuarios', 'Reglas', 'Auditoría']],
    ]);
  });
});

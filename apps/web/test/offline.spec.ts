import { generateKeyPairSync, sign } from 'node:crypto';
import {
  OfflinePackage,
  OfflineRecord,
  afterSync,
  blockFor,
  clearOfflineData,
  insideNow,
  newClientId,
  offlineStore,
  bookingsAt,
  parseDniScan,
  qrCredentialId,
  checkQr,
  searchOffline,
  toSyncRecord,
} from '../src/lib/offline';

const uf40 = 'lot-40';
const CREDENTIAL = '6f1c2a90-3b4d-4e5f-8a7b-9c0d1e2f3a4b';
const COMMUNITY = '11111111-2222-4333-8444-555555555555';

/** Arma un QR con la misma forma que los de SurPass (SP1 + base32 de credencial, barrio, vencimiento y firma). */
function qrText(credentialId: string, communityId: string): string {
  const hex = (id: string) => id.replace(/-/g, '');
  const bytes = Buffer.concat([
    Buffer.from(hex(credentialId), 'hex'),
    Buffer.from(hex(communityId), 'hex'),
    Buffer.alloc(4),
    Buffer.alloc(64, 7),
  ]);
  return encodeQr(bytes);
}

function encodeQr(bytes: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return `SP1${out}`;
}
const uf41 = 'lot-41';

const pkg = (): OfflinePackage => ({
  generatedAt: '2026-12-18T12:00:00.000Z',
  lots: [
    { lotId: uf40, code: '40' },
    { lotId: uf41, code: '41' },
  ],
  persons: [
    {
      personId: 'olga',
      fullName: 'Olga Cuarenta',
      documentNumber: '30111222',
      phone: '11 5555-4040',
      links: [{ lotId: uf40, lotCode: '40', kind: 'owner', resident: true }],
    },
    {
      personId: 'nico',
      fullName: 'Nicolás Pérez',
      documentNumber: '28999000',
      phone: null,
      links: [{ lotId: uf41, lotCode: '41', kind: 'employee', resident: false }],
    },
  ],
  vehicles: [{ plate: 'AB123CD', personId: 'olga', lotId: uf40 }],
  authorizations: [
    {
      authorizationId: 'inv-1',
      lotId: uf40,
      lotCode: '40',
      kind: 'single',
      category: 'visit',
      guestName: 'Ana Invitada',
      guestDocument: '33444555',
      guestBirthDate: null,
      guestPhone: null,
      arrival: 'vehicle',
      plate: 'XY987ZW',
      vehicle: null,
      companionOf: null,
      companions: 0,
      notes: null,
      validFrom: '2026-12-18',
      validUntil: '2026-12-18',
      weekdays: null,
      timeFrom: null,
      timeUntil: null,
      invitedBy: 'Olga Cuarenta',
      state: 'valid',
      inside: null,
      channel: 'portal',
      credentialIds: [CREDENTIAL],
    },
  ],
  workers: [
    {
      workerId: 'obrero-1',
      fullName: 'Rubén Albañil',
      documentNumber: '25000111',
      insuranceUntil: '2027-01-31',
      workId: 'obra-1',
      lotId: uf41,
      lotCode: '41',
      description: 'Pileta',
      contractor: 'Piletas Sur',
      weekdays: [1, 2, 3, 4, 5],
      timeFrom: '08:00',
      timeUntil: '17:00',
      validUntil: '2027-02-28',
      state: 'valid',
    },
  ],
  eventGuests: [
    {
      guestId: 'inv-evento-1',
      fullName: 'Beto Fiesta',
      documentNumber: null,
      eventId: 'evento-1',
      lotId: uf40,
      lotCode: '40',
      title: 'Cumple de Olga',
      notes: null,
      createdByName: 'Olga Cuarenta',
      date: '2026-12-18',
      timeFrom: '20:00',
      timeUntil: '23:59',
      state: 'valid',
    },
  ],
  blocks: [
    {
      id: 'bloqueo-1',
      fullName: 'Mario Malo',
      documentNumber: '20111000',
      plate: 'MAL000',
      reason: 'Amenazó al guardia',
      validUntil: null,
      personId: null,
    },
  ],
  inside: [
    {
      entryId: 'mov-1',
      fullName: 'Carla Visita',
      documentNumber: '31000999',
      category: 'visit',
      lotId: uf41,
      lotCode: '41',
      plate: null,
      vehicle: null,
      ridesWithPlate: null,
      companions: 0,
      since: '2026-12-18T11:00:00.000Z',
      minutesInside: 60,
      maxStayMinutes: null,
      overdue: false,
      curfewAt: null,
      pastCurfew: false,
      minutesPastCurfew: null,
      hasPhoto: false,
    },
  ],
});

const entry = (over: Partial<Extract<OfflineRecord, { kind: 'entry' }>> = {}): OfflineRecord => ({
  kind: 'entry',
  clientId: newClientId(),
  occurredAt: '2026-12-18T12:30:00.000Z',
  lotId: uf40,
  lotCode: '40',
  fullName: 'Olga Cuarenta',
  personId: 'olga',
  basis: 'registry',
  method: 'manual',
  ...over,
});

class MemoryStorage {
  data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

describe('búsqueda en los datos bajados al puesto', () => {
  test('por nombre, sin importar tildes ni mayúsculas, y en cualquier orden', () => {
    expect(searchOffline(pkg(), 'perez nico').persons.map((p) => p.personId)).toEqual(['nico']);
    expect(searchOffline(pkg(), 'OLGA').persons.map((p) => p.personId)).toEqual(['olga']);
  });

  test('por documento, con o sin puntos', () => {
    expect(searchOffline(pkg(), '30.111.222').persons.map((p) => p.personId)).toEqual(['olga']);
    expect(searchOffline(pkg(), '33444555').authorizations.map((a) => a.authorizationId)).toEqual(['inv-1']);
    expect(searchOffline(pkg(), '25000111').workers.map((w) => w.workerId)).toEqual(['obrero-1']);
  });

  test('por patente: trae al dueño del vehículo y la invitación con esa patente', () => {
    const found = searchOffline(pkg(), 'ab 123 cd');
    expect(found.persons.map((p) => p.personId)).toEqual(['olga']);
    expect(searchOffline(pkg(), 'XY987ZW').authorizations).toHaveLength(1);
  });

  test('por UF: "UF 40" o "40" trae a quienes viven ahí, sus invitados y sus eventos', () => {
    for (const query of ['UF 40', 'uf40', '40']) {
      const found = searchOffline(pkg(), query);
      expect(found.persons.map((p) => p.personId)).toEqual(['olga']);
      expect(found.authorizations).toHaveLength(1);
      expect(found.eventGuests).toHaveLength(1);
    }
  });

  test('un invitado a un evento se encuentra por su nombre', () => {
    expect(searchOffline(pkg(), 'beto').eventGuests.map((g) => g.guestId)).toEqual(['inv-evento-1']);
  });

  test('una búsqueda que coincide con un bloqueo lo trae', () => {
    expect(searchOffline(pkg(), 'mario malo').blocks.map((b) => b.id)).toEqual(['bloqueo-1']);
    expect(searchOffline(pkg(), '20.111.000').blocks).toHaveLength(1);
    expect(searchOffline(pkg(), 'MAL 000').blocks).toHaveLength(1);
  });

  test('la lectura del DNI busca por el documento leído', () => {
    const found = searchOffline(pkg(), '00123456789@CUARENTA@OLGA@F@30111222@A@01/02/1970@15/03/2020');
    expect(found.scan).toEqual({ fullName: 'Olga Cuarenta', documentNumber: '30111222', birthDate: '1970-02-01' });
    expect(found.persons.map((p) => p.personId)).toEqual(['olga']);
  });

  test('algo de menos de dos letras no busca nada', () => {
    expect(searchOffline(pkg(), ' a ').persons).toEqual([]);
  });
});

describe('QR de una invitación sin conexión', () => {
  test('se reconoce la credencial y lleva a su invitación', () => {
    const text = qrText(CREDENTIAL, COMMUNITY);
    expect(qrCredentialId(text)).toBe(CREDENTIAL);
    expect(qrCredentialId(` ${text.toLowerCase()} `)).toBe(CREDENTIAL);
    const found = searchOffline(pkg(), text);
    expect(found.qr).toBe('ok');
    expect(found.authorizations.map((a) => a.authorizationId)).toEqual(['inv-1']);
    expect(found.persons).toEqual([]);
  });

  test('un QR que no es de ninguna invitación de los datos bajados se avisa', () => {
    const found = searchOffline(pkg(), qrText('00000000-0000-4000-8000-000000000000', COMMUNITY));
    expect(found.qr).toBe('unknown');
    expect(found.authorizations).toEqual([]);
  });

  describe('firma del QR', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const publicX = publicKey.export({ format: 'jwk' }).x as string;
    const signedQr = (communityId: string, key = privateKey) => {
      const hex = (id: string) => id.replace(/-/g, '');
      const body = Buffer.concat([Buffer.from(hex(CREDENTIAL), 'hex'), Buffer.from(hex(communityId), 'hex'), Buffer.alloc(4)]);
      const signature = sign(null, Buffer.concat([Buffer.from('SP1'), body]), key);
      return encodeQr(Buffer.concat([body, signature]));
    };

    test('un QR firmado por SurPass para este barrio es auténtico', async () => {
      expect(await checkQr(signedQr(COMMUNITY), publicX, COMMUNITY)).toBe('ok');
      expect(await checkQr(` ${signedQr(COMMUNITY).toLowerCase()} `, publicX, COMMUNITY)).toBe('ok');
    });

    test('un QR armado a mano o con otra clave no vale', async () => {
      expect(await checkQr(qrText(CREDENTIAL, COMMUNITY), publicX, COMMUNITY)).toBe('invalid');
      const other = generateKeyPairSync('ed25519').privateKey;
      expect(await checkQr(signedQr(COMMUNITY, other), publicX, COMMUNITY)).toBe('invalid');
      const text = signedQr(COMMUNITY);
      const tampered = text.slice(0, 10) + (text[10] === 'A' ? 'B' : 'A') + text.slice(11);
      expect(await checkQr(tampered, publicX, COMMUNITY)).toBe('invalid');
    });

    test('un QR auténtico de otro barrio se avisa', async () => {
      expect(await checkQr(signedQr('99999999-2222-4333-8444-555555555555'), publicX, COMMUNITY)).toBe('other_community');
    });

    test('sin la clave en el paquete (bajado antes) no se puede verificar', async () => {
      expect(await checkQr(signedQr(COMMUNITY), undefined, COMMUNITY)).toBe('unchecked');
    });
  });

  test('una patente o una UF que empiezan con SP1 no son un QR', () => {
    expect(qrCredentialId('SP1234')).toBeNull();
    expect(searchOffline(pkg(), 'olga').qr).toBeNull();
  });
});

describe('lectura del DNI en el puesto sin conexión', () => {
  test('DNI tarjeta, con arroba o con comillas como manda un lector con teclado en español', () => {
    const scan = { fullName: 'Juan Carlos Pérez', documentNumber: '30111222', birthDate: '1980-05-17' };
    expect(parseDniScan('00412345678@PÉREZ@JUAN CARLOS@M@30111222@A@17/05/1980@01/02/2015')).toEqual(scan);
    expect(parseDniScan('00412345678"PÉREZ"JUAN CARLOS"M"30111222"A"17-05-1980"01-02-2015')).toEqual(scan);
  });

  test('el formato anterior, que empieza con el separador', () => {
    expect(
      parseDniScan(
        '@30111222    @A@1@PEREZ@JUAN@ARGENTINA@17/05/1980@M@01/02/2010@00012345678@7001@01/02/2025@123@0@ILR:2.01',
      ),
    ).toMatchObject({
      fullName: 'Juan Perez',
      documentNumber: '30111222',
    });
  });

  test('un nombre o una patente no son una lectura', () => {
    expect(parseDniScan('Olga Cuarenta')).toBeNull();
    expect(parseDniScan('AB123CD')).toBeNull();
  });
});

describe('bloqueos sin conexión', () => {
  test('frena por documento, por patente o por persona del padrón', () => {
    const p = pkg();
    expect(blockFor(p, { personId: null, documentNumber: '20111000', plate: null })?.reason).toBe('Amenazó al guardia');
    expect(blockFor(p, { personId: null, documentNumber: null, plate: 'MAL000' })).not.toBeNull();
    p.blocks[0].personId = 'olga';
    expect(blockFor(p, { personId: 'olga', documentNumber: null, plate: null })).not.toBeNull();
    expect(blockFor(pkg(), { personId: 'olga', documentNumber: '30111222', plate: 'AB123CD' })).toBeNull();
  });
});

describe('quién está adentro mientras no hay conexión', () => {
  test('suma los ingresos anotados y saca a quien salió, aunque su ingreso no se haya subido', () => {
    const visit = entry({
      fullName: 'Pepe Visita',
      personId: undefined,
      visitor: { fullName: 'Pepe Visita', documentNumber: '40111222' },
      basis: 'phone',
      answeredByPersonId: 'olga',
      category: 'visit',
    });
    const queue: OfflineRecord[] = [
      visit,
      {
        kind: 'exit',
        clientId: newClientId(),
        occurredAt: '2026-12-18T12:40:00.000Z',
        entryId: 'mov-1',
        fullName: 'Carla Visita',
      },
    ];
    expect(insideNow(pkg(), queue).map((i) => i.fullName)).toEqual(['Pepe Visita']);
    queue.push({
      kind: 'exit',
      clientId: newClientId(),
      occurredAt: '2026-12-18T12:50:00.000Z',
      entryClientId: visit.clientId,
      fullName: 'Pepe Visita',
    });
    expect(insideNow(pkg(), queue)).toEqual([]);
  });

  test('los residentes no figuran adentro: entran y salen por el padrón', () => {
    expect(insideNow(pkg(), [entry()]).map((i) => i.fullName)).toEqual(['Carla Visita']);
  });
});

describe('lo que se guarda en la computadora del puesto', () => {
  test('cada barrio tiene sus datos y su lista de pendientes', () => {
    const storage = new MemoryStorage();
    const a = offlineStore(storage, 'barrio-a');
    const b = offlineStore(storage, 'barrio-b');
    a.savePackage(pkg());
    a.saveQueue([entry()]);
    expect(a.loadPackage()?.generatedAt).toBe(pkg().generatedAt);
    expect(a.loadQueue()).toHaveLength(1);
    expect(b.loadPackage()).toBeNull();
    expect(b.loadQueue()).toEqual([]);
  });

  test('algo ilegible guardado se ignora en lugar de romper el puesto', () => {
    const storage = new MemoryStorage();
    const store = offlineStore(storage, 'barrio-a');
    storage.setItem('surpass:sin-conexion:barrio-a:pendientes', '{roto');
    storage.setItem('surpass:sin-conexion:barrio-a:datos', '[]');
    expect(store.loadQueue()).toEqual([]);
    expect(store.loadPackage()).toBeNull();
  });

  test('al salir del sistema se borra todo lo de SurPass sin conexión, y nada más', () => {
    const storage = new MemoryStorage();
    offlineStore(storage, 'barrio-a').savePackage(pkg());
    offlineStore(storage, 'barrio-b').saveQueue([entry()]);
    storage.setItem('otra-cosa', 'x');
    clearOfflineData(storage);
    expect([...storage.data.keys()]).toEqual(['otra-cosa']);
  });
});

describe('subir lo anotado', () => {
  test('a la API va solo lo que ella pide, sin los datos que muestra el puesto', () => {
    const record = entry();
    expect(toSyncRecord(record)).toEqual({
      kind: 'entry',
      clientId: record.clientId,
      occurredAt: record.occurredAt,
      lotId: uf40,
      personId: 'olga',
      basis: 'registry',
      method: 'manual',
    });
  });

  test('lo que la API contestó sale de pendientes; lo que no llegó a contestar queda', () => {
    const [a, b, c] = [entry(), entry(), entry({ fullName: 'Pepe' })];
    const { queue, flagged, rejected, recorded } = afterSync(
      [a, b, c],
      [
        { clientId: a.clientId, status: 'recorded', movementId: 'm1', message: null },
        {
          clientId: b.clientId,
          status: 'rejected',
          movementId: null,
          message: 'No tenías un turno abierto a esa hora.',
        },
      ],
    );
    expect(queue).toEqual([c]);
    expect(recorded).toBe(1);
    expect(rejected).toEqual([{ fullName: 'Olga Cuarenta', message: 'No tenías un turno abierto a esa hora.' }]);
    expect(flagged).toEqual([]);
  });

  test('lo marcado para revisar y lo que ya estaba también cuentan como subido', () => {
    const [a, b, c] = [entry(), entry({ fullName: 'Vito' }), entry()];
    const result = afterSync(
      [a, b, c],
      [
        { clientId: a.clientId, status: 'already', movementId: 'm1', message: null },
        {
          clientId: b.clientId,
          status: 'flagged',
          movementId: 'm2',
          message: 'No figura como residente vigente de la UF 41.',
        },
        { clientId: c.clientId, status: 'skipped', movementId: null, message: 'Ya tenía la salida registrada.' },
      ],
    );
    expect(result.queue).toEqual([]);
    expect(result.recorded).toBe(3);
    expect(result.flagged).toEqual([{ fullName: 'Vito', message: 'No figura como residente vigente de la UF 41.' }]);
  });

  test('el identificador de cada registro es un UUID nuevo, también sin HTTPS', () => {
    const ids = new Set(Array.from({ length: 50 }, newClientId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  describe('reservas sin conexión', () => {
    const booking = (id: string, startsAt: string, endsAt: string) => ({
      id,
      amenityName: 'SUM',
      lotCode: '40',
      from: '',
      until: '',
      startsAt,
      endsAt,
      bookedByName: 'Olga Cuarenta',
      note: null,
      state: 'upcoming' as const,
    });

    test('muestra las que siguen, con el estado a la hora del puesto', () => {
      const p = {
        ...pkg(),
        bookings: [
          booking('terminada', '2026-12-18T13:00:00Z', '2026-12-18T14:00:00Z'),
          booking('en-uso', '2026-12-18T14:30:00Z', '2026-12-18T16:00:00Z'),
          booking('despues', '2026-12-18T18:00:00Z', '2026-12-18T19:00:00Z'),
        ],
      };
      const now = new Date('2026-12-18T15:00:00Z');
      expect(bookingsAt(p, now).map((b) => [b.id, b.state])).toEqual([
        ['en-uso', 'in_use'],
        ['despues', 'upcoming'],
      ]);
    });

    test('un paquete guardado antes de las reservas no tiene ninguna', () => {
      expect(bookingsAt(pkg(), new Date())).toEqual([]);
    });
  });
});

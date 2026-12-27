import { randomBytes } from 'crypto';
import { BAD_CREDENTIALS, digestFetch } from '../digest';
import { DeviceConfig, Driver, ReaderKind } from '../types';

/**
 * Hikvision por ISAPI. Los equipos empujan cada lectura al agente («HTTP listening» en la cámara
 * de patentes, «Alarm host / HTTP host» en el terminal facial), a veces en XML, a veces en JSON,
 * junto con las fotos. El agente le habla al equipo con digest para abrir y para cargar caras.
 */

export interface PushedEvent {
  contentType: string;
  body: Buffer;
  query: URLSearchParams;
}

/** Lo que no es una lectura de verdad: lo que la cámara manda cuando no pudo leer. */
const NOT_READ = /^(unknown|none|null|0+|-+|无车牌|no plate)$/i;

function field(text: string, name: string): string | null {
  const xml = new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`).exec(text);
  if (xml) return xml[1];
  const jsonField = new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`).exec(text);
  if (jsonField) return jsonField[1];
  const jsonNumber = new RegExp(`"${name}"\\s*:\\s*(\\d+)`).exec(text);
  return jsonNumber ? jsonNumber[1] : null;
}

const clean = (v: string | null) => {
  const t = v?.trim() ?? '';
  return t && !NOT_READ.test(t) ? t : null;
};

/**
 * Qué leyó el equipo, como lo espera SurPass: la patente, el número de la persona (el DNI con el
 * que se cargó) o el número de la tarjeta. Null si el aviso no es una lectura útil. Se buscan los
 * campos en todo el cuerpo (las fotos van al lado, en binario) porque cada firmware arma el aviso
 * distinto.
 */
export function valueFromHikvisionEvent(kind: ReaderKind, ev: PushedEvent): string | null {
  const text = ev.body.toString('latin1');
  if (kind === 'plate_camera') {
    return clean(ev.query.get('licensePlate') ?? field(text, 'licensePlate') ?? field(text, 'plateNumber'));
  }
  const isAccess = /AccessControllerEvent/.test(text);
  if (!isAccess) return null;
  if (kind === 'face_terminal') return clean(field(text, 'employeeNoString') ?? field(text, 'employeeNo'));
  return clean(field(text, 'cardNo'));
}

const base = (d: DeviceConfig) => `http://${d.host}:${d.port ?? 80}`;

async function isapi(d: DeviceConfig, method: string, path: string, body: string | Buffer, contentType: string) {
  if (!d.host) throw new Error(`Falta la IP de ${d.name} en Equipos.`);
  const res = await digestFetch(base(d) + path, {
    method,
    user: d.username ?? 'admin',
    password: d.password,
    headers: { 'Content-Type': contentType },
    body,
    timeoutMs: 10_000,
  });
  const text = await res.text();
  if (res.status === 401) throw new Error(BAD_CREDENTIALS);
  // ISAPI contesta 200 con statusCode 1 cuando salió bien; otro código es un rechazo.
  const code = field(text, 'statusCode');
  if (!res.ok || (code !== null && code !== '1')) {
    const sub = field(text, 'subStatusCode') ?? field(text, 'statusString') ?? text.slice(0, 200);
    throw new Error(`${d.name} respondió ${res.status}: ${sub}`);
  }
}

const json = 'application/json';

export const hikvisionDriver: Driver = {
  async open(d) {
    if (d.kind === 'plate_camera') {
      await isapi(d, 'PUT', '/ISAPI/Parking/channels/1/barrierGate', '<BarrierGate><ctrlMode>open</ctrlMode></BarrierGate>', 'application/xml');
    } else {
      await isapi(d, 'PUT', '/ISAPI/AccessControl/RemoteControl/door/1', '<RemoteControlDoor><cmd>open</cmd></RemoteControlDoor>', 'application/xml');
    }
  },
  faces: {
    async upsert(d, person, jpeg) {
      await isapi(
        d,
        'PUT',
        '/ISAPI/AccessControl/UserInfo/SetUp?format=json',
        JSON.stringify({
          UserInfo: {
            employeeNo: person.documentNumber,
            name: person.fullName.slice(0, 32),
            userType: 'normal',
            Valid: { enable: true, beginTime: '2020-01-01T00:00:00', endTime: '2037-12-31T23:59:59', timeType: 'local' },
            doorRight: '1',
            RightPlan: [{ doorNo: 1, planTemplateNo: '1' }],
          },
        }),
        json,
      );
      const boundary = 'surpass' + randomBytes(8).toString('hex');
      const record = JSON.stringify({ faceLibType: 'blackFD', FDID: '1', FPID: person.documentNumber });
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="FaceDataRecord"\r\nContent-Type: application/json\r\n\r\n${record}\r\n`),
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="img"; filename="cara.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`),
        jpeg,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      await isapi(d, 'PUT', '/ISAPI/Intelligent/FDLib/FDSetUp?format=json', body, `multipart/form-data; boundary=${boundary}`);
    },
    async remove(d, documentNumber) {
      await isapi(
        d,
        'PUT',
        '/ISAPI/AccessControl/UserInfo/Delete?format=json',
        JSON.stringify({ UserInfoDelCond: { EmployeeNoList: [{ employeeNo: documentNumber }] } }),
        json,
      );
    },
  },
};

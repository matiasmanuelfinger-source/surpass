/** Lo que SurPass le da al agente de cada equipo (`GET device-agent/config`). */
export type Brand = 'hikvision' | 'dahua' | 'zkteco' | 'shelly';
export type Kind = 'plate_camera' | 'face_terminal' | 'tag_reader' | 'barrier_relay';
export type ReaderKind = Exclude<Kind, 'barrier_relay'>;

export interface DeviceConfig {
  id: string;
  name: string;
  brand: Brand;
  kind: Kind;
  direction: 'entry' | 'exit' | null;
  host: string | null;
  port: number | null;
  username: string | null;
  password: string | null;
  model: string | null;
  serialNumber: string | null;
  /** Solo en un relé de barrera. */
  channels?: { channel: number; name: string }[];
  pulseSeconds?: number;
}

/** Una orden de abrir que SurPass dejó para el equipo (`GET device-agent/commands`). */
export interface Command {
  id: string;
  action: 'open';
  channel: number | null;
  fromDeviceId: string | null;
  reason: string;
  createdAt: string;
}

/** Alguien que tiene que estar cargado en un facial (`GET device-agent/faces`). */
export interface RosterEntry {
  personId: string;
  documentNumber: string;
  fullName: string;
  photoId: string;
}

export interface FacePerson {
  documentNumber: string;
  fullName: string;
}

/** Lo que sabe hacer el agente con una marca. */
export interface Driver {
  /** Abre la barrera o la puerta del propio equipo (cuando no tiene un relé). */
  open?(device: DeviceConfig, channel: number | null): Promise<void>;
  /** Carga y quita personas con su cara en un facial. */
  faces?: {
    upsert(device: DeviceConfig, person: FacePerson, jpeg: Buffer): Promise<void>;
    remove(device: DeviceConfig, documentNumber: string): Promise<void>;
  };
}

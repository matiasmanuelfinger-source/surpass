import { BAD_CREDENTIALS, digestFetch } from '../digest';

export interface ShellyTarget {
  host: string;
  port: number | null;
  password: string | null;
}

/**
 * Le da a la barrera del canal (1 a 3) un pulso de `seconds` segundos con la API local de los
 * Shelly Pro (Gen2): `Switch.Set` prende el interruptor y `toggle_after` le pide al propio Shelly
 * que lo apague solo, así el pulso termina aunque el agente se corte. En Shelly los interruptores
 * se cuentan desde 0. Con clave, el usuario es siempre `admin`.
 */
export async function pulseShelly(
  target: ShellyTarget,
  channel: number,
  seconds: number,
  opts: { timeoutMs?: number } = {},
): Promise<void> {
  if (!Number.isInteger(channel) || channel < 1 || channel > 3) {
    throw new Error(`El canal ${channel} no existe: un Shelly Pro tiene de 1 a 3.`);
  }
  const query = new URLSearchParams({ id: String(channel - 1), on: 'true', toggle_after: String(seconds) });
  const res = await digestFetch(`http://${target.host}:${target.port ?? 80}/rpc/Switch.Set?${query}`, {
    user: target.password ? 'admin' : null,
    password: target.password,
    timeoutMs: opts.timeoutMs,
  });
  if (res.status === 401) throw new Error(BAD_CREDENTIALS);
  if (!res.ok) throw new Error(`El Shelly no abrió el canal ${channel}: respondió ${res.status} ${await res.text()}`);
  await res.arrayBuffer();
}

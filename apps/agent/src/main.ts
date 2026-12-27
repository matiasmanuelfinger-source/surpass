import { join } from 'path';
import { Agent } from './agent';

/**
 * Arranca el agente del barrio. Se configura con variables de entorno:
 * - SURPASS_API_URL: dónde está la API de SurPass (en la misma PC: http://api:3000).
 * - AGENTE_DATOS: carpeta donde guarda lo suyo (de fábrica /datos).
 * - AGENTE_CLAVES: archivo con la clave de cada equipo, una por renglón (de fábrica claves.txt
 *   dentro de AGENTE_DATOS).
 * - AGENTE_PUERTO: puerto donde lo llaman las cámaras y los ZKTeco (de fábrica 8090).
 */
const apiUrl = process.env.SURPASS_API_URL;
if (!apiUrl) {
  console.error('Falta SURPASS_API_URL: la dirección de la API de SurPass.');
  process.exit(1);
}
const stateDir = process.env.AGENTE_DATOS ?? '/datos';
const agent = new Agent({
  apiUrl,
  stateDir,
  keysFile: process.env.AGENTE_CLAVES ?? join(stateDir, 'claves.txt'),
  port: Number(process.env.AGENTE_PUERTO ?? 8090),
});

agent.start().catch((e) => {
  console.error(`El agente no pudo arrancar: ${(e as Error).message}`);
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void agent.stop().then(() => process.exit(0));
  });
}

# SurPass: guía para trabajar en este repositorio

Producto de Sistemas Informáticos del Sur. Control de acceso para countries, clubes y barrios
privados. El dueño del producto (Matías) no revisa código: valida entregas funcionando. Toda
comunicación, mensajes de error de la API, comentarios y nombres de pruebas van en español
rioplatense. Los identificadores del código van en inglés (ver glosario en README.md).

## Comandos

- `pnpm test` corre toda la suite (Jest, contra PostgreSQL real en `surpass_test`).
- `pnpm typecheck` y `pnpm build`.
- `pnpm --filter @surpass/web e2e` recorre el panel en un navegador real (Playwright) contra la API
  compilada y la base `surpass_e2e`. Necesita `pnpm build` antes.
- En `apps/api`: `pnpm migrate`, `pnpm create-super-admin`, `pnpm dev`.
- En `apps/web`: `pnpm dev` (puerto 3001, con `API_URL` apuntando a la API).
- Base local: `docker compose up -d`, o un PostgreSQL 16 con `apps/api/scripts/dev-db.sql` aplicado.
- Sistema completo como lo prueba Matías: `pwsh local/iniciar.ps1` (ver `local/LEEME.md`).

## Reglas que no se negocian

1. **Pruebas primero.** Cada regla de negocio y cada permiso tiene una prueba escrita antes del
   código y vista fallar. La matriz de permisos vive en `test/permissions.spec.ts` y es la
   referencia: si cambia un permiso, cambia primero ahí.
2. **Aislamiento por barrio en la base.** Toda tabla con datos de un barrio lleva `community_id`,
   `enable` + `force row level security` y la política `community_isolation`. Se lee y se escribe
   solo dentro de `Database.withCommunity`. Cada tabla nueva suma su caso a
   `test/tenant-isolation.spec.ts`.
3. **La API nunca usa la conexión del dueño del esquema.** `MIGRATION_DATABASE_URL` es solo para
   migraciones.
4. **Autorización explícita en cada ruta** con `AccessService` (`assert`, `assertAny`,
   `assertPlatform`). Toda ruta pide token salvo las marcadas `@Public()`.
5. **Auditoría en la misma transacción** que el cambio, con `writeAudit`. `audit_log` es de solo
   agregado.
6. **Un movimiento de acceso nunca se modifica**: una corrección es un registro nuevo que apunta
   al original.
7. **Migraciones solo hacia adelante.** No se edita un archivo .sql ya aplicado; se agrega el
   siguiente número.

8. **El panel web no guarda reglas.** Permisos y reglas de negocio viven en la API. El panel solo
   decide qué mostrar con las `actions` que la API informa por barrio. El navegador nunca recibe el
   token: va en una cookie HttpOnly y pasa por `apps/web/src/server/bff.ts`, que rechaza todo
   pedido de escritura que no venga del propio panel.
9. **Cada pantalla nueva suma su recorrido a `apps/web/e2e`.** Matías valida entregas
   funcionando: lo que él va a hacer a mano tiene que estar probado antes en un navegador real.

## Decisiones tomadas

- El día de los movimientos se cuenta en hora de Argentina (`America/Argentina/Buenos_Aires`).
- Las fotos del puesto se guardan en la base como JPEG de hasta 400 KB (el panel las achica a 640 px)
  y se sirven solo por la API con `Cache-Control: private, no-store`.

- SQL escrito a mano con `pg`, sin ORM, para tener control total sobre las políticas por fila.
- Validación de entradas con zod (`parseBody`).
- Contraseñas con scrypt de Node; tokens JWT HS256 de 12 horas. El usuario y sus roles se leen de
  la base en cada pedido, así una baja tiene efecto inmediato.
- Hardware soportado: solo ZKTeco, Dahua y Hikvision (fase 2).
- Panel web en Next.js (App Router), con CSS propio y Montserrat; sin librería de componentes.
  Textos de pantalla en español rioplatense, botones que dicen lo que hacen.
- Un administrador activa cuentas con un enlace de un solo uso (72 h) que él mismo hace llegar.
  Solo para cuentas sin contraseña y sin roles fuera de su barrio.
- Desde el panel se dan de alta solo roles de personal y guardia. Los vecinos llegan con el portal
  de propietarios.
- Entorno de pruebas de Matías: una PC propia con Docker (`docker-compose.local.yml`), sin HTTPS
  y solo dentro de su red. La nube queda para cuando el piloto necesite acceso desde afuera.

## Pendiente conocido de esta base

- Recuperación de contraseña para cuentas ya activadas, y envío del enlace de activación por
  correo o WhatsApp en lugar de entregarlo a mano.
- Editar y dar de baja personas, vehículos, mascotas, accesos y puestos (hoy solo alta).
- Libro de novedades del turno y traspaso de turno (entrega 6).
- Consulta al propietario por la app o WhatsApp con cuenta regresiva (entrega 5); hoy el guardia
  llama por teléfono y asienta la respuesta.
- La cámara del navegador solo funciona en `localhost` o con HTTPS. En la PC de pruebas, desde otra
  computadora de la red la foto se elige como archivo.
- Marcar para el supervisor cuando la patente o el DNI no coinciden con la autorización (llega con
  las autorizaciones de la entrega 4).
- Leer planillas .xlsx directamente (hoy CSV).
- Política de contenido (CSP) estricta en el panel.
- Doble factor obligatorio para administradores y super admin.
- Límite de intentos de ingreso.
- Permisos ajustables por barrio (hoy rige la matriz de fábrica).

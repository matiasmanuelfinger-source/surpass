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

- Invitaciones: el QR y el enlace del invitado no guardan nada secreto en la base. El QR va
  firmado con Ed25519 y el enlace con HMAC, las dos claves derivadas de `JWT_SECRET` (HKDF, en
  `CredentialCodes`). Cambiar `JWT_SECRET` invalida todos los QR y enlaces ya entregados.
- El QR se entrega solo con documento cargado, y el documento se carga una sola vez. Una invitación
  de un día tiene 3 horas de margen de cada lado; una permanente, ninguno.
- Una autorización vale mientras quien la creó siga siendo residente vigente del lote
  (`hostIsCurrent`). No hay que anularlas al quitar a alguien del padrón.
- El lote de un residente no sale del rol: sale de `persons.user_id` y sus vínculos vigentes
  (`residentLink`). El rol da la acción en el barrio; el vínculo dice sobre qué lote.
- Consulta al lote por el portal: el pedido de la guardia es `consultation_requests` y la respuesta
  es una fila de `consultations` con `channel = 'portal'` y `request_id` único, así vale una sola.
  El estado del pedido no se guarda: sale de sus fechas y de su respuesta, con el reloj de la base.
- Tiempos de la consulta: 60 s antes de llamar (`consultationTimeoutSeconds` del barrio), 10 min
  para responder, 30 min para usar una aprobación. El portal y el puesto se enteran preguntando
  cada 2 o 3 segundos (`useLive`), sin conexiones abiertas.
- La página del invitado (`/i/<token>`) y `public/invitations` son las únicas rutas sin sesión
  además del ingreso y la activación. Devuelven lo mínimo y nunca el documento completo.
- El archivo `apps/web/e2e/panel.e2e.ts` corre primero (orden alfabético) porque empieza con la
  plataforma vacía. Un recorrido nuevo tiene que llamarse de modo que quede después.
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
- Segunda parte de la entrega 5: app para iOS y Android, aviso de la consulta con el teléfono
  bloqueado (push) y consulta por WhatsApp. Hoy el residente la ve solo con el portal abierto.
- Pantalla para que la administración cambie los ajustes del barrio (espera antes de llamar,
  margen de las invitaciones, permanencias máximas). Hoy se cambian en `communities.settings`.
- La cámara del navegador solo funciona en `localhost` o con HTTPS. En la PC de pruebas, desde otra
  computadora de la red la foto se elige como archivo.
- Que el titular habilite a un conviviente a crear autorizaciones permanentes (hoy solo el titular).
- Límite de pedidos por minuto en las rutas públicas de la página del invitado.
- Invitar por WhatsApp escribiendo al número del barrio (API oficial de Meta, entrega 5). Hoy el
  residente comparte el enlace desde su propio WhatsApp.
- Delivery y servicio anunciados por horas con permanencia máxima propia: hoy se invitan por día.
- Registrar la salida leyendo el QR funciona mientras la persona figura adentro; la salida por
  patente sigue siendo por búsqueda.
- El enlace del invitado usa la dirección con la que el residente abrió el panel. En la PC de
  pruebas solo abre dentro de la misma red; con la nube pasa a ser una dirección pública.
- Leer planillas .xlsx directamente (hoy CSV).
- Política de contenido (CSP) estricta en el panel.
- Doble factor obligatorio para administradores y super admin.
- Límite de intentos de ingreso.
- Permisos ajustables por barrio (hoy rige la matriz de fábrica).

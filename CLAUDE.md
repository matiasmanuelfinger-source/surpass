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
- Servidor con HTTPS (piloto y barrios): `sh servidor/instalar.sh` (ver `servidor/LEEME.md`).
- En `apps/agent` (el agente del barrio): `pnpm test` (contra equipos y un SurPass de mentira) y
  `pnpm dev` con `SURPASS_API_URL`. `apps/api/test/agent-end-to-end.spec.ts` lo prueba contra la API.
- Prueba de carga (500 UF, un año de 300 ingresos diarios, base aparte `surpass_carga`):
  `pnpm ts-node scripts/prueba-de-carga.ts` en `apps/api`. Imprime cuánto tarda cada pantalla.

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
- El QR se entrega solo con los datos del invitado completos (`missingGuestFields`): nombre y
  apellido, documento, fecha de nacimiento, teléfono y cómo llega (en vehículo, patente y marca,
  modelo y color), los mismos que pediría la guardia, que los ve al leer el QR. Se cargan una sola
  vez; después solo cambia cómo llega. La página no devuelve el documento, la fecha ni el teléfono.
  El documento se carga una sola vez. Una invitación
  de un día tiene 3 horas de margen de cada lado; una permanente, ninguno.
  Un delivery o servicio de un día puede anunciarse por horas (`time_from`, `time_until`, migración
  071): vale la franja con media hora de cada lado (`HOURLY_MARGIN_MINUTES` en `validity.ts`) en vez
  de las 3 horas del día, y puede traer su permanencia máxima (`stay_minutes`, de 5 a 720), que al
  entrar manda sobre la del barrio.
- Una autorización vale mientras quien la creó siga siendo residente vigente del lote
  (`hostIsCurrent`). No hay que anularlas al quitar a alguien del padrón.
- El lote de un residente no sale del rol: sale de `persons.user_id` y sus vínculos vigentes
  (`residentLink`). El rol da la acción en el barrio; el vínculo dice sobre qué lote.
- Consulta al lote por el portal: el pedido de la guardia es `consultation_requests` y la respuesta
  es una fila de `consultations` con `channel = 'portal'` y `request_id` único, así vale una sola.
  El estado del pedido no se guarda: sale de sus fechas y de su respuesta, con el reloj de la base.
- Tiempos de la consulta: 60 s antes de llamar (`consultationTimeoutSeconds` del barrio), 10 min
  para responder (`consultationAnswerMinutes`), 30 min para usar una aprobación
  (`approvalValidMinutes`); los tres son reglas del barrio. Lo que la base necesita leer dentro de
  una consulta sale de `ruleSql` (`src/platform/access-rules.ts`), con los mismos rangos. El portal y el puesto se enteran preguntando
  cada 2 o 3 segundos (`useLive`), sin conexiones abiertas.
- La página del invitado (`/i/<token>`) y `public/invitations` son las únicas rutas sin sesión
  además del ingreso (también el de cada barrio, `/ingresar/<dirección>` con `public/brand/*`), la
  activación, `device-agent/*` (que pide la clave de un equipo) y
  `public/payments/mercadopago/*` (que pide la firma de Mercado Pago). Devuelven lo mínimo y nunca el documento completo.
  Cada enlace de invitado admite 30 pedidos por minuto para mirar y 10 para guardar
  (`public_link_hits`, `src/authorizations/public-link-limit.ts`); pasado eso, 429 con `Retry-After`.
- El archivo `apps/web/e2e/panel.e2e.ts` corre primero (orden alfabético) porque empieza con la
  plataforma vacía. Un recorrido nuevo tiene que llamarse de modo que quede después.
- SQL escrito a mano con `pg`, sin ORM, para tener control total sobre las políticas por fila.
- Validación de entradas con zod (`parseBody`).
- Contraseñas con scrypt de Node; tokens JWT HS256 de 12 horas. El usuario y sus roles se leen de
  la base en cada pedido, así una baja tiene efecto inmediato.
- Ingreso: cinco intentos fallidos en 15 minutos frenan ese correo (`login_attempts`, por huella
  del correo, exista o no la cuenta). El intento se anota antes de verificar la contraseña y se
  borra si sale bien. Cada token lleva `jti`; salir lo anota en `revoked_sessions` y el guard lo
  consulta en cada pedido. Un token sin `jti` no sirve.
- Libro de novedades: una novedad no se edita ni se borra. Desde el puesto se leen 48 horas; quien
  ve todo el barrio lee el libro entero. La nota de traspaso es una novedad de tipo `handover` que
  se escribe al cerrar el turno, y la constancia de lectura vive en el turno que la recibe.
- Comunicados: no se editan; el estado (programado, publicado, retirado) sale de sus fechas y de
  `announcement_withdrawals`. Los leen los residentes, no la guardia. Pueden llevar un adjunto,
  PDF o JPEG de hasta 2 MB (`announcement_attachments`, migración 073, de solo agregado), que se
  carga al publicar y se sirve solo por la API con `no-store`: al vecino mientras el comunicado
  está publicado, a la administración siempre.
- Auditoría: toda acción que se audita tiene su entrada en `src/audit/audit-catalog.ts` (área y
  nombre en castellano). Una prueba recorre `src` y falla si falta alguna. Lo mismo cada dato del
  detalle: su nombre y cómo se lee están en `src/audit/audit-detail.ts` (`DETAIL_KEYS`), y la API
  devuelve `facts` ya dichos en castellano, con nombres en vez de ids. Un dato interno se declara
  `null` y no se muestra. El panel muestra solo `facts`.
- Auditoría de la plataforma (`platform/audit`, `/auditoria`, solo super admin): las entradas sin
  barrio. Se lee fuera de `withCommunity`, así la seguridad por fila deja ver solo esas. El alta de
  un barrio queda en la auditoría de ese barrio y, copiada sin barrio, en la de la plataforma. Se filtra también por acción (`action`); la API
  devuelve las acciones que hay para elegir.
- Correcciones del padrón: una actualización parcial manda solo lo que cambia y la API mira qué
  claves llegaron (`sentFields`), porque `optionalText` convierte lo ausente en nulo. Una persona
  con cuenta o con historia no se borra: se la quita del lote.
- Unir personas duplicadas (`persons/:id/merge`, `registry.manage`): la que queda se lleva vínculos,
  vehículos, foto, cuenta y los datos que le faltan. La duplicada no se borra: su historia es de
  solo agregado y sigue apuntando a ella, con `persons.merged_into` (migración 046); no figura en el
  padrón ni en el puesto. Las reglas que miran a una persona (invitaciones y eventos que creó,
  bloqueos, sectores, seguros, votos) la cuentan como la misma con `effectivePerson` y
  `samePersonAs` (`src/registry/person-merge.ts`). No se unen dos con cuenta ni con documentos
  distintos.
- Unir dos UF (`lots/:id/merge`, `registry.manage`, migración 051): la que queda se lleva los
  vínculos (con su grupo familiar; si alguien ya estaba en las dos queda una vez), vehículos,
  mascotas, invitaciones vigentes, el saldo de expensas (un movimiento `transfer` en cada cuenta,
  con `related_lot_id`, que no se anula) y la suma de los coeficientes. La otra queda dada de baja
  con `merged_into` y no se reactiva; su historia la sigue nombrando. No se une si alguna está
  alquilada, ni si la que se suma tiene emergencia abierta, obra en curso o por empezar, evento o
  reserva por venir, acta sin resolver, pago informado sin revisar o bloqueo de sector vigente.
- Accesos y puestos no se borran: se dan de baja con `retired_at` y se reactivan. Un puesto dado
  de baja no se ofrece en `guard/posts` ni admite turnos nuevos.
- Una UF tampoco se borra: se da de baja con `retired_at` y `retired_reason` (migración 031), solo
  sin nadie vigente, sin saldo de expensas y sin obra en curso o por empezar, y se reactiva. Dada de
  baja no se le carga nada nuevo (`requireActiveLot` en `guard-data.ts`: gente, vehículos,
  mascotas, expensas, pagos, actas, obras, ingresos, consultas, paquetes, planilla) y no se ofrece
  en el puesto, el paquete sin conexión, las expensas ni las actas. Lo ya registrado la sigue
  nombrando. Lo anotado sin conexión se sube igual.
- Padrón desde Excel: el panel lee la primera hoja del .xlsx en el navegador (`src/lib/xlsx.ts`,
  sin librerías: ZIP con `DecompressionStream` y XML, con tope de 20 MB descomprimido) y le manda a
  la API el mismo CSV con `;` de siempre. Las fechas de Excel pasan a dd/mm/aaaa. El .xls viejo no se lee.
- Reglas de acceso del barrio: se leen y se escriben solo por `src/platform/access-rules.ts`
  (valores de fábrica, mínimos y máximos). Viven en `communities.settings`. Decisión de Matías: lo
  que es regla del barrio se elige, no queda fijo en el código. Además de las de la consulta, las
  invitaciones y las permanencias: cuánto dura un rechazo (`rejectionHours`, 1 a 72, 12 de fábrica),
  cuántos días ve el vecino sus paquetes retirados (`parcelHistoryDays`, 7 a 365, 30) y con cuánta
  anticipación avisa un seguro por vencer (`insuranceNoticeDays`, 1 a 90, 15); las tres las lee la
  base con `ruleSql`.
  Cuántos días se guardan las fotos del puesto (`movementPhotoDays`, 30 a 3650, 3650 de fábrica,
  migración 082): `RetentionSweep` (`src/platform/retention.ts`) borra cada hora las vencidas y
  anota `retention.purge` en la auditoría; la base no deja borrar una que sigue dentro del plazo
  (`movement_photo_only_expired`) y la foto sigue sin poder cambiarse. El ingreso queda, sin foto.
- Planillas para descargar: CSV con `;`, BOM y CRLF, armado con `src/reports/csv.ts`, que escribe
  como texto lo que empieza con `=`, `+`, `-` o `@`. Toda descarga se audita.
- Reportes: movimientos, rechazos, permanencias excedidas, toque de queda y totales, en pestañas de `/reportes`.
  El período y su validación viven en `src/reports/period.ts`. Los frenados por la lista de
  bloqueo salen de la auditoría (`block.hit`); el resto, de las tablas del puesto.
- Política de contenido estricta (`src/proxy.ts`, `src/server/csp.ts`): cada página sale con un
  número de un solo uso y solo corren los scripts del panel que lo llevan (`'strict-dynamic'`); nada
  de otros sitios, sin manejadores en atributos. Los estilos en línea se permiten. No fuerza HTTPS
  (la PC de pruebas anda sin certificado). Toda página se arma al pedirla (`dynamic` en el layout).
  `e2e/seguridad-politica-de-contenido.e2e.ts` mete un script en el HTML y verifica que no corre.
- El BFF rechaza también las lecturas que el navegador marca como pedidas desde otro sitio
  (`Sec-Fetch-Site`) y responde `no-store` salvo que la API diga otra cosa.
- Los mensajes que zod arma solo salen en castellano (`z.config` en `src/common/http.ts`). Los
  propios siguen yendo escritos a mano, en rioplatense.
- Hardware soportado: solo ZKTeco, Dahua y Hikvision (fase 2), más relés Shelly para las barreras.
- Relés de barrera (migración 084): las barreras no tienen red, tienen entrada de pulsador. Un Shelly
  Pro 1, Pro 2 o Pro 3 (de una a tres barreras, `channel_names`) se cablea al pulsador: es un equipo
  `kind = 'barrier_relay'`, marca `shelly`, sin sentido, que no lee. Cada cámara, facial o lector
  dice qué canal de qué relé del mismo puesto o sector abre su barrera (`devices/:id/relay`,
  `devices.manage`); sin relé la orden va al propio equipo. Toda orden de abrir pasa por
  `queueOpen` (`src/devices/barrier-relay.ts`), que la manda al relé con su canal y el equipo de
  origen (`device_commands.channel`, `from_device_id`). El guardia abre a mano cada barrera del relé
  con motivo. Un relé con equipos cableados no se da de baja. El agente le da un pulso de 1 s.
- Guardia en el teléfono: el panel se instala desde el navegador (`app/manifest.ts`, íconos en
  `public/iconos`). En pantallas táctiles (`pointer: coarse`) lo que se toca mide al menos 44 px;
  `e2e/seguridad-telefono.e2e.ts` lo mide. En ese recorrido las capturas son del tamaño de la
  pantalla: la de página completa le quita a Chromium la pantalla táctil simulada.
- Panel en el teléfono (hasta 52rem): el lateral queda como una barra con la marca y el botón
  «Menú», que abre las secciones y la cuenta; elegir una lo cierra. Hasta 40rem las tablas se leen
  como tarjetas: `CardTables` (`components/frame-client.tsx`) copia el título de cada columna a sus
  celdas (`data-label`) y el CSS arma la tarjeta. En los recorridos, `goTo` (`e2e/menu.ts`) abre el
  menú cuando hace falta. En el puesto la búsqueda va antes que los tipos de ingreso.
- Inicio por perfil (`/b/<barrio>/inicio`, `can.home`): la administración y los vecinos entran ahí;
  la guardia sigue entrando a su puesto y el rondín a su ronda. Las tarjetas salen de
  `src/lib/home.ts` (`residentCards`, `staffCards`), cada dato solo si el rol lo lee, y lo que pide
  atención va primero. Los avisos del portal (comunicados sin leer, foto para el facial) viven solo
  en el inicio; la consulta pendiente sigue arriba de todas las pantallas. Con 10 secciones o más
  el menú se agrupa (`groupLinks`) y la cuenta (Mi cuenta, Salir) va arriba de las secciones. Al
  ingresar, los recorridos pasan por `fromHome` (`e2e/menu.ts`).
- Formularios del panel: la hora se escribe en 24 h (`HourInput`, texto HH:MM) porque el selector
  del navegador muestra a. m. y p. m.; día y hora van en dos campos (`DayAndHour`, manda
  AAAA-MM-DDTHH:MM). Lo nuevo se carga desde un botón que despliega el formulario (`NewItem`,
  abierto si no hay nada cargado), así la lista se ve primero; en los recorridos, `openNew`. Las
  acciones de una fila van en «Acciones» (`.menu-acciones`). La ayuda de cada pantalla es un
  renglón y el resto va en «Cómo funciona». Expensas se parte en pestañas (`?vista=liquidar`,
  `?vista=cobro`). El padrón muestra el titular de hoy y su teléfono (`holder` en `GET lots`).
- Panel web en Next.js (App Router), con CSS propio y Montserrat; sin librería de componentes.
  Textos de pantalla en español rioplatense, botones que dicen lo que hacen.
- Un administrador activa cuentas con un enlace de un solo uso (72 h) que él mismo hace llegar.
  Solo para cuentas sin contraseña y sin roles fuera de su barrio.
- Correo saliente (opcional, `SMTP_URL`, `MAIL_FROM`, `PANEL_URL`; `src/mail/`, con nodemailer): los
  enlaces de activación y de contraseña que genera la administración salen solos al correo de la
  persona y la respuesta dice a dónde (`emailedTo`). Si el correo falla, el enlace sale igual para
  mandarlo a mano. Las pruebas cambian el envío con `mail` en `createTestApp`.
- Contraseña olvidada: el administrador genera un enlace de un solo uso (24 h, `purpose =
  'password_reset'`), nunca para su propia cuenta. Usarlo sube `users.session_version`, que va en
  el token (`sv`), y cierra todas las sesiones de la persona. Un token sin `sv` vale como versión 0.
  La persona lo pide sola desde el ingreso («Olvidé mi contraseña», `auth/password-help`, sin
  sesión): la respuesta es la misma exista o no la cuenta, y la administración de cada barrio donde
  tiene un rol lo ve en Usuarios (`passwordHelpAt`, `password_help_requests`, migración 077, de solo
  agregado). El pedido sigue abierto 72 horas o hasta que se le genera el enlace; repetirlo en 15
  minutos no suma otro.
- Cerrar sesiones: la administración cierra todas las de una persona (mismos límites que el enlace
  de contraseña) y cada uno las suyas desde Mi cuenta, subiendo `session_version`. Cerrar el turno
  cierra la sesión con la que se cerró (`revokeSessionIn`, misma transacción); el teléfono sigue.
- Doble factor (TOTP) obligatorio para super admin y administradores de organización y de barrio
  (`needsSecondFactor`); hasta activarlo, el guard responde 403 `second_factor_required` salvo en
  las rutas `@WithoutSecondFactor`. La clave va cifrada con una derivada de `JWT_SECRET`; los
  códigos de recuperación, como huella. Al super admin se lo quita el script de la PC
  (`local/quitar-doble-factor`). Las pruebas de la API lo apagan por defecto (`createTestApp`);
  el e2e lo usa de verdad (`e2e/second-factor.ts`).
- Desde el panel se dan de alta solo roles de personal y guardia. Los vecinos llegan con el portal
  de propietarios.
- Entorno de pruebas de Matías: una PC propia con Docker (`docker-compose.local.yml`), sin HTTPS
  y solo dentro de su red.
- Servidor publicado (`servidor/`): cualquier Linux con Docker; Caddy adelante con HTTPS de Let's
  Encrypt para el dominio. De la API se publican solo `public/payments/*` y `device-agent/*`; lo
  demás pasa por el panel. Caddy escribe siempre `X-Surpass-Client-Ip` (pisa lo que mande el
  navegador), el BFF lo pasa en el ingreso y la API lo mira solo con `TRUST_CLIENT_IP=1`. Con esa
  dirección el ingreso se frena por correo y conexión (5), por conexión (20, IPv6 por /64) y por
  correo desde todas (50), en 15 minutos (`login_attempts.address_hash`, migración 055, huella con
  clave). Copia diaria con `pg_dump` como superusuario (las tablas fuerzan RLS), 14 días, en
  `servidor/copias`; `restaurar.sh` guarda antes cómo estaba.
  `copias-afuera` (imagen de rclone, `servidor/copias-afuera.sh`) sube cada copia cifrada
  (`COPIAS_AFUERA_CLAVE`, la genera `instalar.sh`) a un S3 aparte, 60 días, y avisa a un monitor
  externo (`COPIAS_AVISO_URL`, al estilo healthchecks.io: una vez por día si está bien, `/fail` si
  falta la copia, no subió o el disco pasó el 90 %); `traer-copia.sh` la baja de vuelta.
  `/health` (y `/salud` por Caddy, para un monitor como UptimeRobot) da 503 si la base no contesta.
  Los registros de Docker rotan (5 de 10 MB).

- Avisos con el teléfono bloqueado (Web Push, sin librerías ni tiendas): `me/push` da la clave del
  servidor (VAPID, derivada de `JWT_SECRET` en `PushKeys`) y activa o apaga los avisos de un
  teléfono (`push_subscriptions`, migración 056, tabla de plataforma). Solo se aceptan servicios de
  avisos conocidos (`isPushEndpoint`: Google, Apple, Mozilla, Microsoft), así la API no le habla a
  cualquier dirección. Cada suscripción queda atada a la sesión que la activó: salir o cerrar
  todas las sesiones la apaga. `PushService.notify` cifra (RFC 8291) y manda después de responder,
  sin esperar; un 404 o 410 borra la suscripción. Urgentes (no se apagan, quedan en pantalla): la
  consulta de la guardia a los residentes de la UF, la emergencia a quien tiene turno abierto en el
  barrio y «la guardia va en camino» a quien la mandó. De todos los días (`topic`, cada uno los apaga
  en Mi cuenta, `push_muted_topics`, migración 057): paquete recibido, respuesta de la
  administración a un pedido, comunicado (el programado avisa al llegar su hora:
  `AnnouncementNotices` mira cada minuto y anota en `announcement_notices`), expensas liquidadas,
  pago informado aceptado o rechazado, reserva aprobada, rechazada o cancelada por la
  administración, horario de la lista de espera, votación nueva, acta y su resolución; y para la
  administración y el jefe de seguridad (`guard`), alguien del cuadrante que no tomó su turno a los
  10 minutos o una ronda programada que no empezó a los 30 (`StaffAlerts` mira cada minuto y anota
  en `staff_alerts`, migración 062, para avisar una vez); para la administración y su personal
  (`insurance`, migración 063), un seguro o ART que entra en los 15 días antes de vencer y otra vez
  al vencer, de quienes todavía pueden entrar. Los de los vecinos van a
  residentes vigentes (`residentUsers` en `src/push/recipients.ts`) y solo después de confirmar la
  transacción (`notifyAfter`, `afterCommit` de `Database`). El panel los activa desde la invitación de arriba (`PushNudge`, «Más
  tarde» la esconde en ese teléfono) o Mi cuenta (`PushSettings`); lo que se ve al llegar lo arma
  `public/sw.js`. En iPhone solo con el panel agregado a la pantalla de inicio; sin HTTPS no hay.
  Chromium sin ventana dice siempre que los avisos están bloqueados: el e2e simula el permiso y el
  servicio de avisos, y `test/sw.spec.ts` prueba lo que muestra el teléfono.
- Documentos del barrio (`/documentos`, `community_documents`, migración 058): reglamento,
  formularios, actas de asamblea. Los carga la administración y su personal (`documents.manage`), PDF
  o JPEG de hasta 2 MB en la base, servidos solo por la API con `no-store`. Cada uno es para todos,
  para los vecinos o para el personal y la guardia; quién es vecino o personal sale de sus acciones
  (`audiencesOf` en `documents.controller.ts`). No se editan ni se borran: se retiran con motivo
  (`community_document_withdrawals`) y la administración los sigue viendo. Uno para vecinos les
  avisa al teléfono (tema de comunicados).
- En pantallas, mensajes y planillas se dice **UF** (femenino: "la UF", "Ocupada"), nunca "lote".
  En el código sigue siendo `lot`, y las direcciones (`/padron/lotes/`, `?lote=`) no cambian. La
  planilla del padrón acepta la columna «lote» o «uf».
- Grupo familiar de la UF: el titular de hoy (propietario, o inquilino si la UF está alquilada)
  arma su grupo desde el portal (`household.manage`). Cada miembro apunta al vínculo de su titular
  (`household_link_id`). Mientras rige un alquiler, el propietario y su grupo no figuran como
  residentes (decisión de Matías). Si un vínculo rige lo dice solo `lot_link_current` en la base,
  vía `linkIsCurrent`: no repetir la regla de fechas en otro lado. La administración
  (`registry.manage`) pone en un grupo a un conviviente o personal de la casa cargado por planilla o
  desde la ficha (`PUT lots/:id/residents/:linkId/household`, el titular tiene que ser propietario
  o inquilino vigente de esa UF). El titular corrige nombre, teléfono y fecha de nacimiento de su
  grupo (`PATCH lots/:id/household/:linkId`); el documento solo si faltaba, y no a quien figura
  también en otra UF (eso lo corrige la administración).
  El propietario habilita a un conviviente de su grupo a crear autorizaciones permanentes
  (`PUT lots/:id/household/:linkId/permanent-authorizations`, `lot_links.may_authorize_permanent`,
  migración 052); la API lo mira con `permanentGrant` y solo si el grupo es de un propietario (el
  inquilino no crea permanentes). Al quitarlo, las que ya creó siguen hasta que alguien las anule.
- Lista de bloqueo: la cargan la administración y el jefe de seguridad; frena por documento,
  patente o persona del padrón, nunca por nombre solo. La API la mira al registrar un ingreso y al
  pedir la consulta (`refuseIfBlocked` en `src/guard/block-list.ts`), y cada intento frenado se
  audita aparte, aunque el ingreso se rechace. Un bloqueo no se edita: se levanta con motivo.
- Emergencias: avisa un residente vigente de la UF (`residentLink`); una UF tiene una sola abierta
  a la vez y un segundo aviso devuelve esa (se ordenan con `pg_advisory_xact_lock` por UF). Se
  toma una vez, con turno abierto, y se cierra una vez; el estado sale de
  `emergency_acknowledgements` y `emergency_closures`. Puesto y portal preguntan cada 3 segundos.
- Obras y contratistas: la administración (`works.manage`) carga la obra de una UF y su personal
  con el vencimiento del seguro. Un obrero entra solo si la obra está en curso, es día y hora de
  trabajo y su seguro rige (`usableWorker` en `src/works/work-data.ts`, que da el motivo si no). Una
  obra no se borra: se da por terminada con motivo; a un obrero se lo quita (`removed_at`). El
  residente vigente ve las obras de su UF en el portal (`works.view_own_lot`, `works/mine`): las
  que siguen y las de los últimos 180 días, con el personal sin documentos. No las carga.
- Eventos: los arma un residente vigente desde el portal, con lista de invitados (DNI opcional);
  los modifican quien lo armó o el titular. El puesto deja entrar a un invitado sin consulta desde
  `eventEarlyEntryMinutes` antes (una hora de fábrica) hasta el final (`usableEventGuest` en `src/events/event-data.ts`), y el evento
  vale mientras quien lo armó siga siendo residente. Un evento no se borra: se cancela. La
  administración, su personal y el jefe de seguridad los ven todos (`events.view_all`, Eventos del
  barrio), sin cambiarlos. Un evento puede ir en un espacio común: se arma sobre una reserva de la
  misma UF (`events.booking_id`, migración 053), en pie, sin otro evento en pie y que abarque su
  horario (`requireBookingFor` en `events.controller.ts`). El puesto y la administración ven dónde
  es (`place`); el vecino no cancela una reserva con evento en pie (primero cancela el evento) y,
  si la cancela la administración, el evento lo avisa (`bookingCancelled`) pero sigue en pie.
- WhatsApp sin API: todo lo que se manda por WhatsApp sale del WhatsApp propio de quien lo envía,
  con un enlace `wa.me` armado en `apps/web/src/lib/whatsapp.ts` (número argentino a `549` + 10
  dígitos; sin teléfono válido, WhatsApp pide elegir el contacto). Las respuestas no vuelven a SurPass.
- Puesto sin internet: con el turno abierto el puesto guarda el paquete del puesto en
  `localStorage` y, sin conexión, busca y anota ahí (`src/lib/offline.ts`). Al volver sube lo
  anotado a `movements/offline`; la API verifica cada registro y lo que no puede verificar lo
  registra igual con `basis = 'offline'` y una revisión, nunca lo pierde. El paquete lleva la clave
  pública del QR (`qrPublicKey`): sin conexión el puesto verifica la firma Ed25519 y el barrio con
  WebCrypto (`checkQr`); un paquete viejo o un navegador sin Ed25519 lo toman sin verificar. Reintentar no duplica
  (`offline_client_id`). Las reglas que se comparten con el puesto en línea viven en
  `src/guard/movement-rules.ts`. El paquete lleva también las reservas confirmadas de las próximas 24 horas
  (`bookingsAt` en el panel les pone el estado sin conexión). La página del puesto se vuelve a abrir sin conexión (recargar o abrir
  el ícono): `public/sw.js` guarda la pantalla `/b/<barrio>/guardia` (primero el servidor, sin
  conexión lo último guardado, nunca una redirección) y los archivos de `/_next/static`; el puesto
  se lo pide al abrir (`keepGuardPageOffline`). Salir la borra con el resto (`forgetOfflineData`).
  Solo con HTTPS o en `localhost`.
- Equipos del acceso: la API decide con cada lectura (`processRead` en `src/devices/device-reads.ts`)
  y la guarda en `device_reads`, de solo agregado. La barrera se abre sola solo con un turno abierto
  en el puesto del equipo, y el movimiento va a nombre de ese guardia. El facial reconoce por DNI.
  Un agente del barrio traduce cada marca a `device-agent/*` con la clave del equipo (se ve una vez,
  la base guarda su huella). El panel tiene además un simulador (`devices/:id/simulate`). Los equipos los
  da de alta y configura solo soporte, el super admin (`devices.manage`, decisión de Matías); la
  administración y el jefe de seguridad los ven (`devices.view`) y la administración asigna los TAG
  (`tags.manage`). La clave de cada aparato va cifrada (`DeviceSecrets`) y solo la recibe el agente
  (`device-agent/config`).
- Agente del barrio (`apps/agent`, Node sin dependencias, imagen `agent` del `Dockerfile`, servicio
  `agente` de los compose): corre en la PC del acceso al lado de SurPass (decisión de Matías: por
  ahora todo en una PC). Lee las claves de los equipos de `local/agente/claves.txt` (las suma
  `local/agregar-equipo`; las toma solo, sin reiniciar), baja cada equipo de `device-agent/config`
  y escucha en el puerto 8090. Hikvision avisa a `/hikvision/<id>/<parte secreta>` (`pushToken`,
  derivada de la clave del equipo; las direcciones quedan en `direcciones-para-los-equipos.txt`);
  a Dahua se suscribe el agente (`eventManager.cgi?action=attach`); ZKTeco llama por PUSH
  (`/iclock/*`) y se reconoce por el número de serie de Equipos. Pregunta las órdenes cada segundo:
  a un relé le da el pulso con `Switch.Set` y `toggle_after` (digest SHA-256, usuario `admin`); sin
  relé abre el propio equipo (barrierGate o RemoteControl de Hikvision, openStrobe u openDoor de
  Dahua, `CONTROL DEVICE 01010105` de ZKTeco). Una lectura que no pudo subir en 20 segundos se
  descarta (decisión mía: abrir tarde es peor que no abrir) y las marcas de ZKTeco de más de 5
  minutos no se suben. Caras: compara `device-agent/faces` con lo que recuerda haber cargado
  (`caras-<equipo>.json` en el volumen `agente-datos`), carga y quita por DNI y avisa a
  `faces/report`; lo que falla se reintenta cada 5 minutos. Cada pedido del agente anota
  `devices.agent_seen_at` (migración 085, a lo sumo cada 30 s): Equipos y el puesto muestran si el
  equipo está conectado (`agentOnline`, menos de 2 minutos, reloj de la base). En `servidor/` el
  agente va apagado (`COMPOSE_PROFILES=agente`) y escucha solo en `AGENTE_ESCUCHA`.
- Fotos para los faciales: una por persona en `person_photos` (JPEG de hasta 200 KB); cambiarla
  reemplaza y quitarla borra, porque es un dato biométrico. Quién va a cada facial y cómo está
  salen de `src/devices/face-roster.ts` (`FACE_ROSTER`, `FACE_STATUS`): foto, DNI, vínculo
  vigente con UF activa y sin bloqueo. El agente baja la lista y las fotos (`device-agent/faces`)
  y avisa qué hizo (`face_syncs`, de solo agregado; el último aviso manda). El vecino carga la
  suya desde el portal solo la primera vez (`faces/mine`); cambiarla es de la administración. La
  API pide al menos 320 px de lado (`jpegSize`) y el panel revisa luz, nitidez y la cara
  (`lib/face-check.ts`) antes de mandarla.
  Ley 25.326: es un dato biométrico y se guarda solo con `consent: true` (el vecino lo acepta; la
  administración declara que la persona firmó el suyo). Cada foto deja su constancia en
  `face_consents` (migración 083, de solo agregado, con `PRIVACY_POLICY_VERSION`), que queda aunque
  la foto se borre. El vecino borra la suya cuando quiere (`DELETE faces/mine`) y puede volver a
  cargarla. La política de privacidad está en `/privacidad`, sin sesión, enlazada desde la portada;
  si cambia el texto, cambia la versión en la API.
- Sectores (gimnasio, sauna, playroom, SUM): los arma la administración (`sectors.manage`) con
  quiénes entran, días y horario; un equipo va en un puesto o en un sector, uno de los dos. Un
  equipo de sector decide solo, sin guardia ni movimiento (`decideSectorRead` en
  `src/sectors/sector-rules.ts`). Bloqueo por persona o por UF con motivo (`sectors.block`,
  también el jefe de seguridad), de solo agregado; se levanta con motivo. El facial de un sector
  lleva solo a quienes pueden entrar (`FACE_ROSTER(device)`).
- Marca del barrio: logo (PNG en `community_logos`), color principal, acento y dirección de
  ingreso propia, en **Marca del barrio** (`community.configure`). Los colores pisan `--negro` y
  `--dorado` solo en el lateral y en la portada; la API exige contraste (`src/platform/brand.ts`)
  para que el texto claro se lea encima. Sin marca, el barrio usa la de SurPass.
- Permisos del barrio (`/permisos`, `communities/:id/permissions`, `community.configure`): la
  administración ajusta solo los roles del personal (administrativo, intendencia) y de la guardia
  (jefe, supervisor, guardia, rondín): les saca una acción de fábrica o les da una que tenga otro
  rol de su mismo grupo (`ADJUSTABLE_GROUPS`, `adjustableActions` en `src/authz/permissions.ts`).
  Nunca lo protegido (`PROTECTED_ACTIONS`: configurar, usuarios, equipos, auditoría, plataforma) ni
  los roles de administración y de vecinos. Se guarda en `communities.settings.permissions` y se lee
  solo con `adjustmentsOf`; `can()` lo aplica a los roles de barrio. Un registro de auditoría por rol
  que cambió, con cómo quedó. Los avisos y las listas que salen por permiso (a quién se le asigna un
  pedido, quién recibe el aviso de uno atrasado, de un turno o una ronda que no empezó, o de un
  seguro por vencer) usan los mismos ajustes: `rolesWith` (`src/authz/community-roles.ts`) da los
  roles del barrio que tienen la acción. Quién es de la guardia (`GUARD_ROLES`) sigue siendo por rol.
- Ajustes del barrio (`/ajustes`): nombre, tipo, dirección y teléfono de la guardia
  (`communities/:id/profile`), más los enlaces a cada pantalla de configuración. El invitado ve
  la dirección y el teléfono de la guardia.
- Paquetería: recibe y entrega la guardia de turno (`parcels.receive`); el paquete sale una sola
  vez de la guardia (`parcel_handoffs` único por paquete) y nada se edita. El aviso al vecino sale
  del WhatsApp del puesto (`parcelMessage`). El vecino ve lo suyo 30 días después de retirarlo.
  La guardia le saca hasta 3 fotos al recibirlo (`parcel_photos`, migración 059, como las del
  pedido). Un residente vigente de la UF autoriza a otra persona a retirarlo, con documento
  opcional (`parcel_pickup_authorizations`, de solo agregado: vale la última, solo mientras espera);
  la guardia la ve y el campo «Quién lo retira» viene escrito. Quien lo retira puede firmar en la pantalla
  del puesto (`SignaturePad`): JPEG de hasta 100 KB en `parcel_handoff_signatures` (migración 067, una
  por paquete, de solo agregado), que ven los mismos que ven las fotos.
- Reservas de espacios comunes: reserva un residente vigente de la UF; que dos reservas vigentes no
  se pisen lo asegura la base (`amenity_bookings_no_overlap`, extensión `btree_gist`) y la API las
  ordena con un candado por espacio. Una reserva no se mueve: se cancela (la API solo escribe las
  columnas de la cancelación). Los horarios son de media hora, en hora de Argentina. El puesto ve
  las de hoy (`guard/bookings`, con `movements.register`), sin las canceladas ni sus motivos.
  Un espacio puede pedir aprobación (`amenities.requires_approval`, migración 054): la reserva copia
  la regla (`needs_approval`), ocupa el horario mientras espera y se revisa una vez
  (`amenity_booking_reviews`, de solo agregado); rechazar pide motivo y además la cancela. El estado
  sale de `bookingState` (`src/amenities/booking-rules.ts`); el puesto ve solo las confirmadas
  (`bookingConfirmed`) y no se arma un evento sobre una pendiente. Lista de espera
  (`amenity_waitlist`): un residente se anota solo a un horario ocupado; al cancelarse o rechazarse
  una reserva, `offerFreedSlot` le da el horario al primero de la lista que entra (residente, sin
  pisarse y bajo el tope de la UF), con la nota «De la lista de espera».
  Precio por reserva (`amenities.price`, migración 072): la reserva copia el precio del momento y,
  al quedar confirmada (al reservar, al aprobarla o al pasarle el horario de la lista de espera),
  `chargeBooking` (`src/fees/ledger.ts`) lo anota en la cuenta de la UF (`kind = 'booking'`, uno por
  reserva). Cancelarla o rechazarla lo anula con un `reversal` (`refundBooking`); desde Expensas no
  se anula a mano. Un espacio con precio puede fijar hasta cuántas horas antes se cancela sin cargo
  (`free_cancel_hours`, migración 074, la reserva lo copia): si quien reservó la cancela después, el
  cargo queda (`lateCancel` en `booking-rules.ts`, `keptCharge` en la auditoría); si la cancela la
  administración, se anula igual. Aunque el horario pase a la lista de espera, el cargo queda.
  El espacio puede cobrar solo una parte al cancelar tarde (`late_cancel_percent`, migración 078, de
  1 a 100, solo con plazo; vacío es el precio entero; la reserva lo copia): el resto vuelve con un
  `reversal` por esa parte (`refundBooking` con `keptPercent`) y Expensas lo muestra «Devuelto en
  parte» (`partlyReversed`).
- Pedidos y reclamos: escribe un residente vigente de la UF (`residentLink`); atienden la
  administración, su personal y la intendencia (`requests.manage`). Pedido y mensajes son de solo
  agregado y el estado sale del último mensaje que lo cambió. Cerrado (resuelto o rechazado) no
  admite mensajes salvo que la administración lo reabra. Hasta 3 fotos al abrirlo (`request_photos`) y en cada
  mensaje (`request_update_photos`, migración 065), como las del acta
  (`infraction_photos`) y las del descargo (`infraction_appeal_photos`, migración 064): JPEG de hasta 400 KB, de solo agregado, por `src/common/attached-photos.ts`
  y servidas solo por la API a quien ve el pedido o el acta.
  Un pedido abierto se asigna a quien atiende pedidos en el barrio (administración, su personal o
  intendencia; `request_assignments`, migración 061, de solo agregado: vale la última, nula lo deja
  sin asignar). Le llega un aviso al teléfono y lo ve en «Asignados a mí».
  Plazos de respuesta por tipo, en horas (`communities.settings.requestDeadlines`,
  `src/requests/response-deadlines.ts`; los fija `community.configure`, pestaña «Plazos de respuesta»):
  un pedido abierto sin respuesta de quien atiende pasado el plazo figura atrasado (`overdue`, del
  reloj de la base) y `StaffAlerts` avisa una vez a quien lo tiene asignado o, sin asignar, a quienes
  atienden pedidos (`request_overdue`, migración 068). El vecino no ve el plazo.
- Rondas: puntos de control y recorridos los arman la administración y el jefe de seguridad
  (`patrols.manage`). El código de un punto sale de `CheckpointCodes` (HMAC con clave derivada de
  `JWT_SECRET`, más la versión del punto) y no se guarda. Una ronda por persona a la vez; guarda
  los puntos del recorrido al empezar y termina sola con el último. No pide turno abierto, porque
  el rondín puede no tener puesto. Rondas, marcas y finales son de solo agregado. Un recorrido puede
  tener días y horarios (`patrol_routes.weekdays`, `times`); si se hizo cada ronda programada no se
  guarda: sale de las rondas que empezaron desde 15 minutos antes hasta 30 después (`slotsOfDay`
  en `src/patrols/patrol-schedule.ts`, `GET patrol-schedule`). Se ve en Rondas, en Mi ronda y en el inicio.
- Leer un QR con la cámara del teléfono (Mi ronda y el puesto): `components/camera-scan.tsx`, con el
  `BarcodeDetector` del navegador, sin librerías. El botón aparece solo si hay lector y cámara; lo
  leído va al mismo campo que el lector (en Mi ronda marca el punto, en el puesto busca). En los
  recorridos la cámara y el lector se simulan (`e2e/camera.ts`).
- Presentismo: el cuadrante (`duty_slots`) lo arman la administración y el jefe de seguridad
  (`attendance.manage`); la base impide que una persona tenga dos turnos que se pisen. Cómo se
  cumplió no se guarda: sale de los `shifts` que pisan el horario (`attendanceOf` en
  `src/attendance/attendance.ts`, 10 minutos de margen). Un turno real que cubre dos turnos del
  cuadrante se parte donde se tocan (`minutesFor`): un hueco entre los dos va al primero. El rondín toma turno (`patrols.walk`)
  pero no deja nota de traspaso. Un turno del cuadrante no se edita: se quita. Una semana se copia
  a las siguientes, hasta 8 (`duty-slots/copy-week`): lo que se pisaría con un turno ya cargado, de
  quien ya no es de la guardia, en un puesto dado de baja o en un día de franco se saltea y se
  devuelve con el motivo. Francos y licencias (`duty_leaves`, migración 070: franco, vacaciones,
  enfermedad u otra, por días, se quitan y no se editan; la nota no va a la auditoría): ese día no
  se le cargan turnos, un turno que ya tenía figura `on_leave` y no es falta ni avisa. Un turno se
  pasa a otra persona (`duty-slots/:id/replace`): el original se quita y el nuevo apunta a él
  (`replaces_slot_id`), en la misma transacción.
- Infracciones: actas contra una UF (`infractions.report`, también la guardia y el rondín), un
  descargo por acta de un residente vigente y una resolución de la administración
  (`infractions.manage`): multa con monto, apercibimiento o anulada. Todo de solo agregado; el
  estado sale de si hay resolución y descargo. La multa pasa sola a la cuenta de la UF
  (`chargeFine` en `src/fees/ledger.ts`, en la misma transacción que la resolución).
  Reglamento de multas: monto por tipo en `communities.settings.fineSchedule`
  (`src/infractions/fine-schedule.ts`, lo cambia `infractions.manage`). Cada acta trae la
  reincidencia (`priorCount`: multas y apercibimientos de la misma UF por el mismo tipo en el año
  anterior) y la multa sugerida (monto × vez); el vecino no ve ninguna de las dos. La sugerencia no
  se impone: la administración escribe el monto.
- Encuestas y votaciones: publica la administración (`polls.manage`), vota un residente vigente
  (`polls.vote`): una vez por persona en una encuesta (`per_person`) o una vez por UF en una
  votación (`per_unit`, con `residentLink`). Quién votó (`poll_participations`) y qué
  (`poll_ballots`, sin votante ni hora) van separados para que el voto sea secreto; la auditoría
  no guarda la opción. El estado sale de `closes_at` y `poll_closures`. Los vecinos ven el
  resultado al cerrar; la administración, en vivo.
- Votación por coeficiente y quórum (migración 050): una votación por UF puede contar cada voto por
  `lots.fee_share` (`weighting = 'share'`) y pedir un quórum en % de las UF habilitadas o del
  coeficiente. Las habilitadas (activas, con un residente vigente) y su coeficiente quedan fijas al
  publicar (`eligible_units`, `eligible_share`); la boleta guarda el coeficiente al votar, sin la
  UF (quien tenga la base podría deducir la UF si su coeficiente es único; la API solo da totales).
  Una UF sin coeficiente no vota por coeficiente. Si hubo quórum y quién ganó lo dice la API
  (`quorumReached`, `winnerOptionId`): sin quórum o con empate no gana nadie. El acta
  (`polls/:id/minutes`, `polls.manage`, auditada) sale al cerrar, con las UF que votaron y nunca qué
  votó cada una; el panel la muestra para imprimir en `/votaciones/<id>/acta`.
  Mayorías especiales (migración 060, solo por UF): para ganar, la más votada puede necesitar más
  de la mitad, dos tercios o todos (`majority`), sobre los votos emitidos o sobre todo lo habilitado
  al publicar (`majority_base`, UF o coeficiente); sobre lo habilitado, quien no vota cuenta en
  contra. Lo dice la API (`majorityReached` en `polls.controller.ts`); sin la mayoría no gana nadie.
  Doble exigencia (`weighting = 'both'`, migración 069): se cuenta por UF y por coeficiente a la vez;
  votan solo las UF con coeficiente (las habilitadas son esas), el quórum y la mayoría se piden de
  las dos maneras y gana solo si es la más votada de las dos (`countsAgree`).
  Por superficie (`weighting = 'area'`, migración 080): cada voto cuenta los m² de la UF
  (`lots.area_m2`, se carga en la ficha de la UF del padrón, `registry.manage`), con las mismas
  reglas que por coeficiente (`weightColumn` en `polls.controller.ts`); la UF sin superficie no vota.
  Al unir dos UF, la que queda suma las dos superficies.
- Expensas: la cuenta de cada UF es `ledger_entries`, de solo agregado; el saldo es la suma (lo
  que se debe suma, lo pagado resta). Un mes se liquida una vez (`fee_periods`); un error se anula
  con un movimiento `reversal` que apunta al original, una sola vez. Liquida y cobra
  `fees.manage` (administración y su personal); el vecino ve su UF (`fees.view_own_lot`).
- Coeficiente y mora: cada UF puede tener un coeficiente de expensas (`lots.fee_share`, porcentaje;
  nulo no entra en el reparto). Un mes se liquida con el monto de cada UF o con un total que la API
  reparte en proporción al coeficiente, con los centavos del redondeo a la UF de mayor coeficiente
  (`splitByShare`). El interés por mora es opcional al liquidar (hasta 20 %): un movimiento
  `interest` por UF sobre lo vencido (saldo menos expensas e intereses que todavía no vencieron),
  atado al mes y con su vencimiento (`chargeLateInterest`, migración 045). El total del mes cuenta
  solo las expensas. Al liquidar se elige cómo se cuenta (`lateInterestMode`): de una vez (de
  fábrica) o por día de atraso, hasta 1 % por día (`chargeDailyInterest`): lo pagado cancela primero
  lo más viejo y cada cargo impago suma desde su vencimiento o desde el último interés de la UF, así
  los mismos días no se cobran dos veces.
- Cobro en línea: cada barrio cobra con su cuenta de Mercado Pago (Checkout Pro), con el token y
  la clave de los avisos cifrados (`PaymentSecrets`, AES-256-GCM, clave derivada de `JWT_SECRET`).
  El aviso (`public/payments/mercadopago/:barrio`, sin sesión) vale solo firmado; la API pregunta
  el pago a Mercado Pago y anota solo uno aprobado, del barrio y por el monto exacto, una vez por
  pago de Mercado Pago (`creditIntent` en `src/fees/online-credit.ts`). Paga el residente vigente
  el saldo completo o una parte (`amount` en `fees/checkout`, hasta el saldo; «Pagar una parte» en el panel). Sin `PUBLIC_API_URL` no hay Mercado Pago; con `PAYMENTS_SIMULATOR=1` (la PC
  de pruebas y el e2e) hay cobro simulado, aprobado desde una pantalla del panel.
  Si Mercado Pago avisa que un pago entrado se devolvió (`refunded`) o tuvo contracargo
  (`charged_back`), se anula solo con un `reversal` y su motivo, una vez (`reverseOnlinePayment`).
  Una devolución parcial (el pago sigue aprobado, con `transaction_amount_refunded`) vuelve a sumar
  a la deuda solo lo devuelto que falta anotar, con un movimiento `refund` que apunta al pago
  (`refund_of`, migración 079, `refundOnlinePayment`); puede haber varias y entre todas no pasan el
  pago. Si después lo devuelve entero, lo que falta entra como otra devolución. Ni la devolución ni
  un pago con devoluciones se anulan a mano.
- Pago informado (`fees/payment-reports`, migración 049): un residente vigente de la UF informa una
  transferencia, un depósito o un cheque con el comprobante (PDF o JPEG de hasta 2 MB, servido solo
  por la API con `no-store`). No toca el saldo hasta que `fees.manage` lo acepta: aceptar anota el
  pago en `ledger_entries` en la misma transacción; rechazar pide motivo. Se revisa una vez
  (`payment_report_reviews`); todo de solo agregado. Lo pendiente sale en el inicio y en la pestaña
  `?vista=informados` de Expensas.
- Facturación de SurPass (`/facturacion`, rutas `platform/billing/*`): solo el super admin. Tablas
  `billing_*` de plataforma, sin aislamiento por barrio. Abono por UF activa (con un vínculo
  vigente) según el plan, más la puesta en marcha en la primera factura vigente. Facturar el mes
  se repite sin duplicar; una factura no se edita: se paga o se anula con motivo, una vez.
- Tablero del puesto: el tipo de ingreso y "a pie o en vehículo" se eligen con botones; el
  vehículo (marca, modelo y color) va en `movements.vehicle` y pide patente. Cuando el vecino avisa
  por teléfono, la guardia de turno carga una invitación de un día a su nombre (`channel =
  'guard_phone'`, `guard/phone-invitations`); los esperados del día salen de `guard/expected`.
  Los tipos que elige la guardia viven en `VISITOR_CATEGORIES` (`guard-data.ts`).
- Acompañantes sin invitación propia: en la ficha del ingreso con invitación, la guardia de turno
  carga nombre y documento de cada uno (`guard/companion-invitations`) y cada uno queda con una
  invitación de un día (`channel = 'guard_companion'`, `companion_of` apunta a la de origen) y su
  propio ingreso. Sin llamar, hasta los acompañantes que declaró quien invitó; para más, un
  residente vigente de la UF los autoriza y la invitación va a su nombre.
- Invitaciones del barrio (`/invitaciones-del-barrio`, `GET authorizations`, migración 076): las de
  todas las UF para quien tiene `invitations.view_all` (administración, su personal, jefe de
  seguridad); sin búsqueda, las que todavía sirven, y con `estado=todas` también anuladas y vencidas.
  Con `invitations.manage` (administración y jefe de seguridad) se anula una con motivo
  (`revoke_reason`, el vecino lo ve) y se le pone hora propia de toque de queda
  (`authorizations.curfew_time`), que manda sobre la de la persona, la UF y el tipo.
- Toque de queda: hora por tipo de visita en `communities.settings.curfew` (vía
  `src/platform/access-rules.ts`, de fábrica ninguna), hora de una UF para sus visitas
  (`lots.curfew_time`, migración 066, manda sobre la del tipo) y hora propia de una persona del padrón
  (`persons.curfew_time`), que manda sobre todas (`curfewAt`). Nunca para residentes. Un invitado a
  un evento no lo tiene antes de que el evento termine (el mayor de los dos). Empieza entre 12:00 y 05:00 y corre
  hasta las 6 (`curfew_start` en la base). Queda fija al entrar en `movements.curfew_at` (online, sin
  conexión y equipos); "Adentro ahora" calcula si ya pasó con el reloj de la base. El puesto
  pita una vez por persona que lo pasa (`beep` en `lib/beep.ts`) y Reportes tiene la pestaña «Toque
  de queda» (`reports/curfew`, con planilla) con quien salió tarde o sigue adentro; los totales
  lo cuentan por día de ingreso.
- Seguros y ART: cada uno con su archivo en `insurance_documents` (PDF o JPEG de hasta 2 MB en la
  base, de solo agregado, vencidos y vigentes), de un obrero (`works.manage`) o de un empleado o
  proveedor del padrón (`registry.manage`). Se sirven solo por la API con `Cache-Control: private,
  no-store`. Uno que vence después renueva `work_workers.insurance_until`; al del padrón el puesto
  lo muestra y no lo frena, salvo que el barrio pida seguro al día (`requireInsurance` en
  `communities.settings`, casilla en Reglas de acceso, de fábrica no): entonces un empleado o
  proveedor del padrón sin seguro vigente no entra (`refuseIfUninsured` en
  `src/insurance/insurance-rule.ts`, 409 `insurance_required`), y un equipo no le abre solo (decide
  el guardia); sin conexión se registra igual, para revisar. Uno cargado por error se retira con motivo
  (`insurance_document_withdrawals`, migración 075, de solo agregado): queda guardado y a la vista
  de quien carga seguros, pero no cuenta para vencimientos ni avisos y la guardia no lo ve. Si daba el
  seguro del obrero, vuelve al mejor que queda o, sin otro, queda vencido desde ayer. Los vencidos y los que vencen en 15 días (`insurance/expiring`, de quienes todavía
  pueden entrar) se avisan en el inicio de quien maneja obras o el padrón.
- Ficha de terceros (empleados y proveedores del padrón, como en OpenKey): tarea de una lista fija
  (`TRADES` en `src/registry/trades.ts`, nombres en `TRADE_LABEL` del panel), empresa y CUIT en
  `persons`. Los papeles (certificado de antecedentes por fecha de emisión, licencia y monotributo
  por vencimiento) van en `person_documents`, PDF o JPEG de hasta 2 MB, de solo agregado: se guardan
  todos. Las notas de comportamiento (`person_notes`, semáforo bien/regular/mal) las escriben la
  administración y la guardia; el semáforo es el de la última. La auditoría guarda el semáforo y no
  el texto. El puesto lo ve al buscar (`PERSON_PAPERS`, `PERSON_BEHAVIOR` en `src/registry/third-party.ts`).
- Ingreso y salida de varios juntos (`movements/entries/batch`, `movements/exits/batch`, hasta 30):
  cada uno pasa por las mismas reglas que de a uno (`enter` y `exit` en `movements.controller.ts`)
  en una sola transacción; si uno no puede, no entra ni sale nadie y el error lleva `index`. En el
  puesto se arma con «Entran varios juntos» (`group-entry.tsx`) y la patente va con el primero,
  que maneja; la salida se elige con «Junto» en Adentro ahora.
  Con patente en el primero, el ingreso de cada acompañante apunta al suyo (`movements.rides_with`,
  migración 081; `ridesWithPlate` en Adentro ahora y en la búsqueda): buscando la patente en el
  puesto aparecen todos los del vehículo y salen juntos («Salen los N del vehículo»,
  `vehicleGroups` en `lib/inside.ts`). La cámara de salida registra solo al que maneja: los
  acompañantes pueden quedarse.
- «Asistir» una lectura de equipo (`device_read_assists`, migración 048): la que quedó para la
  guardia (`decision = 'guard'`) se completa desde el puesto con un ingreso o egreso normal que
  lleva `deviceReadId`. Solo con turno abierto en el puesto del equipo, en el mismo sentido, una
  vez y hasta 15 minutos después (`assistableRead` en `src/devices/read-assist.ts`); toma el medio
  del equipo y la patente de la cámara, y manda la orden de abrir.
- «Adentro ahora» se filtra en el panel (`filterInside` en `lib/inside.ts`: nombre, documento,
  patente o UF, tipo y solo excedidos), en el puesto y en el inicio; la planilla
  (`movements/inside/export`, la guardia también) se audita. Historial de visitas
  (`movements/history`, `movements.view_all`, `/movimientos/historial`): por documento o por
  patente, de toda la vida del barrio, con los rechazos por documento; se llega tocando un nombre.
- Errores de validación en el panel: se muestran solo los mensajes de la API, sin el nombre del campo
  (`messageOf` en `lib/client.ts`). Cada mensaje propio tiene que decir qué falta por sí solo.
- Montos en el panel: se escriben como en Argentina («85.000», «1.234,50») y se leen con
  `parseMoney` de `lib/labels.ts`.
## Pendiente conocido de esta base

- Con correo configurado, el enlace sale solo, pero lo sigue generando la administración: la persona
  no se manda sola un enlace para cambiar su contraseña (el correo cargado puede no estar
  verificado). Los enlaces del grupo familiar siguen yendo solo por WhatsApp.
- Segunda parte de la entrega 5: app de tiendas para iOS y Android y consulta por WhatsApp. Los
  avisos con el teléfono bloqueado ya están (Web Push, solo con HTTPS), sin correo.
- Guardia en el teléfono: es el mismo panel instalado en la pantalla de inicio (sin tiendas). Sin
  HTTPS no hay cámara, ni avisos con el teléfono bloqueado, ni puesto que se abra sin conexión.
- Comunicados por correo.
- Límite de intentos por conexión: rige solo en el servidor con Caddy. En la PC de pruebas (sin
  proxy) sigue el freno por correo solo, y quien conoce un correo puede frenarle el ingreso.
- La cámara del navegador solo funciona en `localhost` o con HTTPS. En la PC de pruebas, desde otra
  computadora de la red la foto se elige como archivo.
- Invitar por WhatsApp escribiendo al número del barrio (API oficial de Meta, entrega 5). Hoy el
  residente comparte el enlace desde su propio WhatsApp.
- Registrar la salida leyendo el QR funciona mientras la persona figura adentro. La salida por
  patente junta a los del vehículo solo si entraron juntos con «Entran varios juntos» (no sin
  conexión).
- El enlace del invitado usa la dirección con la que el residente abrió el panel. En la PC de
  pruebas solo abre dentro de la misma red; con la nube pasa a ser una dirección pública.
- Obras: el propietario ve la obra de su UF en el portal pero no la carga ni suma personal (lo
  hace la administración).
- Puesto sin internet: en la PC de pruebas desde otra computadora (sin HTTPS) la página no se
  vuelve a abrir sin conexión; las reglas de horario se
  miran al subir, y un ingreso en regla puede quedar marcado para revisar.
- Equipos: el agente está probado con equipos simulados según los manuales de cada marca; falta
  probarlo con un equipo real de cada modelo (lectura, apertura y carga de caras; en ZKTeco la carga
  de caras depende del modelo). Los ZKTeco se reconocen solo por número de serie: la red de los
  equipos tiene que ser aparte. Sin guardia de turno la barrera no se abre sola (habría que decidir
  si algún barrio lo quiere). Los TAG no se cargan en los lectores: decide SurPass con cada lectura.
- Reservas: el precio va a las expensas; no hay seña ni cobro aparte.
- Cobro en línea: solo Mercado Pago (sin otras pasarelas); con Mercado Pago real hace falta la nube
  (dirección pública con HTTPS).
- Facturación de SurPass: sin factura electrónica de ARCA (se hace aparte con los montos de la
  consola), sin módulos activados por plan (hoy el plan es solo un precio), sin ajuste automático
  por IPC ni cobro en línea al barrio.
- Expensas: el interés se carga al liquidar cada mes (de una vez o por día de atraso); no se suma
  solo cada día. Sin aviso por correo. Las multas resueltas antes de la migración 027 no se
  pasaron a la cuenta.
- Seguros y ART: un archivo cargado por error se retira pero no se borra, el aviso de
  vencimiento no va por correo.
- Lectura del QR con la cámara: solo donde el navegador trae lector de códigos (Chrome en Android,
  Safari reciente) y con HTTPS; en Chrome de computadora y en Firefox se escribe o se usa el lector.

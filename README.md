# SurPass

Plataforma de control de acceso para countries, clubes y barrios privados, de Sistemas Informáticos del Sur.

Un solo sistema para la guardia, la administración y los propietarios. Cada barrio es un cliente aislado
dentro de la misma plataforma, y una administradora o empresa de seguridad puede operar varios barrios.

## Estado

Fase 1, entrega 5 de 7, primera parte: la guardia consulta al lote por el portal y el residente
aprueba o rechaza desde su teléfono. La app, las notificaciones y WhatsApp son la segunda parte.

| Listo | Qué hace |
| --- | --- |
| Base de datos | Organizaciones, barrios, usuarios, roles, accesos, puestos, padrón y auditoría, con aislamiento por barrio en la propia base |
| Ingreso | Correo y contraseña, sesión de 12 horas. Quien da de alta a un usuario genera un enlace de un solo uso para que fije su contraseña |
| Roles y permisos | 13 roles en tres ámbitos (plataforma, organización, barrio) y la matriz de permisos de la fase 1 |
| Padrón | Lotes, personas, vínculo con el lote (propietario, conviviente, inquilino, empleado, proveedor), vehículos y mascotas |
| Importación | Carga del padrón desde una planilla CSV, con vista previa, todo o nada y sin duplicar al repetir |
| Panel web | Ingreso, activación de cuenta, barrios, padrón, importación, usuarios, accesos y puestos de guardia |
| Portal del propietario | El residente invita por un día o por varios, comparte el enlace por WhatsApp, ve si su invitado ya entró, anula o repite una invitación y consulta los movimientos de su lote. La administración le da el acceso desde la ficha del lote |
| Autorizaciones permanentes | El titular autoriza a personal de la casa, proveedores o visitas frecuentes con días y horarios, con o sin fecha de fin |
| Consulta al lote por el portal | Por una visita sin invitación, el guardia consulta al lote con nombre, foto y motivo. El residente lo ve en cualquier pantalla de su portal y aprueba o rechaza. Si nadie responde a tiempo, el puesto muestra los teléfonos |
| Página del invitado | Sin cuenta ni instalación: abre el enlace, completa su documento y recibe un código QR firmado |
| Puesto de guardia | Turnos por puesto, búsqueda por nombre, DNI, patente o lote, lectura del código de barras del DNI y del QR de una invitación, ingresos con autorización del padrón, de una invitación o de un residente consultado por el portal o por teléfono, rechazos, egresos, foto, quién está adentro y movimientos en vivo entre puestos |
| Movimientos | Lista del turno para la guardia y del día para la administración. Correcciones y anulaciones de supervisores, que nunca modifican el registro original |
| Instalación en una PC | Todo el sistema con un doble clic sobre Docker Desktop. Ver [local/LEEME.md](local/LEEME.md) |

Lo que sigue: la app para iOS y Android, las notificaciones y la consulta por WhatsApp (necesitan
las cuentas de Apple, Google Play y Meta, y la nube).

## Estructura

```
apps/api            API (NestJS + PostgreSQL)
  migrations/       Esquema de la base, en archivos .sql numerados
  src/db            Conexión, transacciones por barrio y migraciones
  src/auth          Contraseñas, tokens, ingreso y activación de cuentas
  src/authz         Roles, ámbitos y matriz de permisos
  src/platform      Organizaciones, barrios, accesos, puestos y usuarios
  src/registry      Padrón e importación desde planilla
  src/guard         Puesto de guardia: turnos, búsqueda, lectura del DNI, ingresos, egresos y correcciones
  src/authorizations Invitaciones, autorizaciones permanentes, código QR, portal del residente y página del invitado
  src/audit         Registro de auditoría
  test/             Pruebas (corren contra un PostgreSQL real)
apps/web            Panel de administración (Next.js)
  src/server        Sesión y reenvío de pedidos a la API, del lado del servidor
  src/app           Pantallas
  test/             Pruebas del lado servidor del panel
  e2e/              Recorrido completo en un navegador real (Playwright)
local/              Instalación en una PC propia con Docker
```

## Probarlo en una PC propia

Para ver el sistema funcionando sin instalar herramientas de desarrollo, seguí
[local/LEEME.md](local/LEEME.md): Docker Desktop, un doble clic y queda en `http://localhost:8080`.

## Puesta en marcha para desarrollo

Requiere Node 22, pnpm 10 y Docker.

```bash
pnpm install
docker compose up -d                 # PostgreSQL 16 con los roles y bases de desarrollo
cp apps/api/.env.example apps/api/.env

cd apps/api
export $(grep -v '^#' .env | xargs)
pnpm migrate                         # crea o actualiza el esquema
SUPER_ADMIN_EMAIL=vos@ejemplo.com SUPER_ADMIN_NAME="Tu Nombre" \
  SUPER_ADMIN_PASSWORD="una-clave-de-12-o-mas" pnpm create-super-admin
pnpm dev                             # API en http://localhost:3000

cd ../web
pnpm dev                             # panel en http://localhost:3001
```

## Pruebas

```bash
pnpm test                            # API y lado servidor del panel
pnpm typecheck
pnpm build && pnpm --filter @surpass/web e2e   # recorrido del panel en un navegador real
```

Las pruebas de la API usan la base `surpass_test` y las de punta a punta `surpass_e2e`. Las dos se
vacían y reciben las migraciones al empezar.

## Cómo guarda la sesión el panel

El navegador nunca ve el token de la API. Al ingresar, el servidor del panel lo guarda en una
cookie `HttpOnly` y reenvía cada pedido a la API con ese token. Como la cookie viaja sola, todo
pedido que cambia datos tiene que venir del propio panel: se compara el encabezado `Origin` con el
`Host` y lo que llega de otro sitio se rechaza sin tocar la API.

## Cómo se aíslan los barrios

Toda tabla con datos de un barrio lleva `community_id` y una política de seguridad por fila en
PostgreSQL. La API se conecta con un rol sin privilegios y fija el barrio de cada operación dentro
de una transacción (`Database.withCommunity`). Sin barrio en contexto esas tablas se ven vacías, y
la base rechaza escribir una fila a nombre de otro barrio. Un error de programación en la API no
alcanza para cruzar datos entre barrios.

## Reglas del puesto de guardia

- Sin turno abierto en un puesto no se registra nada. Todo movimiento guarda puesto, guardia y hora.
- Un vínculo vigente con el lote (propietario, conviviente, inquilino, empleado, proveedor) alcanza
  para entrar a ese lote. Sin vínculo vigente, decide un residente del lote: el guardia lo llama y
  deja asentado quién atendió y si aprobó o rechazó.
- Un rechazo frena nuevos intentos de la misma visita al mismo lote durante 12 horas, aunque otro
  residente diga que sí. Solo un supervisor lo pasa por alto, con motivo escrito.
- Si quien entra figura adentro sin salida, el sistema avisa. Si el guardia confirma, se cierra la
  permanencia anterior con una salida marcada como no registrada en su momento.
- Delivery y servicio tienen permanencia máxima (60 y 240 minutos de fábrica, ajustables en la
  configuración del barrio). Las excedidas aparecen primero en "Adentro ahora".
- Movimientos, consultas y fotos son de solo agregado en la base, también para su dueño. Una
  corrección o una anulación es un registro nuevo que apunta al anterior.
- El puesto se actualiza solo cada 2 segundos, así lo que registra un puesto aparece en los demás.

## Reglas de la consulta al lote

- Por una visita sin invitación el guardia consulta al lote. Si algún residente vigente del lote usa
  el portal, puede consultar por ahí; si no, llama por teléfono como siempre.
- La consulta lleva nombre, tipo de ingreso, patente, acompañantes, observaciones y foto. El
  documento de la visita no viaja al portal.
- Responde cualquier residente vigente del lote (titular, conviviente o inquilino) con su cuenta
  activa. Vale la primera respuesta; el resto se entera de quién respondió.
- La guardia espera 60 segundos antes de llamar por teléfono (`consultationTimeoutSeconds` en la
  configuración del barrio, entre 15 y 600). La consulta se puede responder desde el portal
  durante 10 minutos; al asentar una respuesta por teléfono, el puesto la retira.
- Una aprobación sirve para un solo ingreso, de esa visita a ese lote, durante 30 minutos. El
  ingreso guarda la foto y el tipo con los que se consultó.
- Un rechazo desde el portal vale lo mismo que uno por teléfono: frena a esa visita 12 horas y solo
  un supervisor lo pasa por alto. El puesto lo sigue viendo 10 minutos entre sus consultas.
- La respuesta queda asentada como una consulta más, con el canal (portal o teléfono), y se ve en
  Movimientos y en los movimientos del lote.
- El portal pregunta cada 3 segundos si hay consultas. Tiene que estar abierto: el aviso con el
  teléfono bloqueado llega con la app (segunda parte de la entrega).

## Reglas de las invitaciones

- Hay tres tipos. **Un día:** un solo ingreso, ese día, con 3 horas de margen antes y después.
  **Varios días:** entre dos fechas, sin límite de ingresos, hasta 30 días. **Permanente:** días de
  la semana y horario, con o sin fecha de fin. El margen y el máximo de días se ajustan en la
  configuración del barrio (`invitationMarginHours`, `maxInvitationDays`).
- Invitan el titular, el conviviente y el inquilino, cada uno para los lotes donde es residente
  vigente. Las permanentes las crea solo el titular.
- Una invitación la anula quien la creó o el titular del lote, y deja de valer al instante. También
  deja de valer sola si quien la creó ya no es residente vigente del lote.
- El invitado recibe su QR recién cuando la invitación tiene un documento, cargado por el residente
  o por él mismo. El documento se carga una sola vez; la patente se puede cambiar.
- El QR lleva el identificador de la credencial, el barrio, el vencimiento y una firma Ed25519. No
  lleva datos personales. La guardia lo lee con el lector, que escribe el texto como un teclado, y
  el servidor verifica la firma y el estado. La clave de la firma se deriva de `JWT_SECRET`.
- Con una autorización vigente no hace falta consultar al lote. Si el documento o la patente no
  coinciden con lo declarado, el ingreso sigue y queda marcado para el supervisor en Movimientos.
- El residente ve los movimientos de su lote de los últimos 60 días, sin números de documento.

## Glosario del código

| En el código | En el producto |
| --- | --- |
| `organization` | Administradora o empresa de seguridad con varios barrios |
| `community` | Barrio, country o club |
| `gate` | Acceso o portería |
| `guard_post` | Puesto de guardia |
| `lot` | Lote o unidad funcional |
| `person` | Persona del padrón (puede no tener usuario) |
| `lot_link` | Vínculo de una persona con un lote |
| `member` | Usuario con un rol en el barrio |
| `role_assignment` | Rol de un usuario en un ámbito |
| `shift` | Turno de un guardia en un puesto |
| `movement` | Ingreso o egreso registrado en un puesto |
| `consultation` | Respuesta del lote por una visita sin aviso: quién respondió, qué dijo y por dónde (teléfono o portal) |
| `consultation_request` | Consulta que la guardia le manda al lote por el portal y espera respuesta |
| `origin_id` | Primer registro de una cadena de correcciones |
| `authorization` | Invitación (un día o varios) o autorización permanente de un lote para una persona |
| `credential` | Lo que el invitado muestra para entrar con su autorización: hoy, el código QR |

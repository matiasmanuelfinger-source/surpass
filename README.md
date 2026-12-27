# SurPass

Plataforma de control de acceso para countries, clubes y barrios privados, de Sistemas Informáticos del Sur.

Un solo sistema para la guardia, la administración y los propietarios. Cada barrio es un cliente aislado
dentro de la misma plataforma, y una administradora o empresa de seguridad puede operar varios barrios.

## Estado

Fase 1, entrega 6 de 7: libro de novedades con traspaso de turno, comunicados, reportes,
auditoría, reglas de acceso y revisión de seguridad. De la entrega 5 está la primera parte (la
consulta a la UF por el portal); la app, las notificaciones y WhatsApp son la segunda.

| Listo | Qué hace |
| --- | --- |
| Base de datos | Organizaciones, barrios, usuarios, roles, accesos, puestos, padrón y auditoría, con aislamiento por barrio en la propia base |
| Ingreso | Correo y contraseña, sesión de 12 horas que se cierra de verdad al salir y al cerrar el turno del puesto. La administración cierra todas las sesiones de una persona, y cada uno las suyas desde Mi cuenta. Cinco contraseñas mal seguidas frenan ese correo 15 minutos. Super admin y administradores entran además con un código de una app (doble factor), obligatorio para ellos. Quien da de alta a un usuario genera un enlace de un solo uso para que fije su contraseña, y otro si después se la olvida |
| Roles y permisos | 13 roles en tres ámbitos (plataforma, organización, barrio) y la matriz de permisos de la fase 1 |
| Padrón | UF, personas, vínculo con la UF (propietario, conviviente, inquilino, empleado, proveedor), vehículos y mascotas. Todo se corrige y se da de baja desde la ficha de la UF, también la UF entera (su número, su manzana, y darla de baja con motivo cuando se une con otra o se cargó por error; se reactiva) |
| Importación | Carga del padrón desde una planilla de Excel (.xlsx, la primera hoja) o CSV, con vista previa, todo o nada y sin duplicar al repetir |
| Panel web | Ingreso, activación de cuenta, barrios, padrón, importación, usuarios, accesos y puestos de guardia (con cambio de nombre, baja y reactivación) |
| Portal del propietario | El residente invita por un día o por varios, comparte el enlace por WhatsApp, ve si su invitado ya entró, anula o repite una invitación y consulta los movimientos de su UF. La administración le da el acceso desde la ficha de la UF. El titular (o el inquilino, si la UF está alquilada) arma su grupo familiar: suma a su familia y al personal de la casa, y le da portal a su familia |
| Autorizaciones permanentes | El titular autoriza a personal de la casa, proveedores o visitas frecuentes con días y horarios, con o sin fecha de fin |
| Consulta a la UF por el portal | Por una visita sin invitación, el guardia consulta a la UF con nombre, foto y motivo. El residente lo ve en cualquier pantalla de su portal y aprueba o rechaza. Mientras espera, el guardia puede avisarle por WhatsApp desde el teléfono del puesto. Si nadie responde a tiempo, el puesto muestra los teléfonos |
| Página del invitado | Sin cuenta ni instalación: abre el enlace, completa sus datos (nombre y apellido, documento, nacimiento, teléfono y vehículo) y recibe un código QR firmado |
| Puesto de guardia | Turnos por puesto, búsqueda por nombre, DNI, patente o UF, lectura del código de barras del DNI y del QR de una invitación, ingresos con autorización del padrón, de una invitación o de un residente consultado por el portal o por teléfono, rechazos, egresos, foto, quién está adentro y movimientos en vivo entre puestos |
| Movimientos | Lista del turno para la guardia y del día para la administración. Correcciones y anulaciones de supervisores, que nunca modifican el registro original |
| Libro de novedades | La guardia anota novedades, incidentes y mantenimiento con fotos. Al cerrar el turno deja una nota, y quien toma el puesto la lee y deja constancia antes de empezar. La administración lee el libro de todos los puestos |
| Comunicados | La administración publica o programa un comunicado, ve quién lo leyó y lo retira. El residente lo ve en su portal, con aviso de los que tiene sin leer |
| Reportes | Movimientos de cualquier período por UF, persona, patente, guardia, sentido y tipo; rechazos (de la UF y de la lista de bloqueo); permanencias excedidas; totales por día, puesto y tipo. Cada uno se descarga como planilla |
| Auditoría | Quién hizo qué y cuándo, con filtros y cada dato dicho en castellano (la UF, la persona, el puesto, el monto, de cuánto a cuánto cambió una regla). La administración ve todo; el jefe de seguridad, lo de la guardia. El super admin ve aparte la auditoría de la plataforma: empresas nuevas, precios y facturación, activaciones, doble factor e ingresos frenados. Nadie la cambia ni la borra |
| Lista de bloqueo | La administración y el jefe de seguridad bloquean a una persona por documento o a un vehículo por patente, con motivo y, si quieren, fecha de fin. El puesto la ve en rojo al buscarla y SurPass no deja registrarle el ingreso. Un bloqueo se levanta con motivo y queda en la historia |
| Botón de emergencias | El residente avisa desde el portal una emergencia médica, un robo, un incendio u otra, en su UF. El puesto la ve en rojo arriba de todo (con un pitido), un guardia de turno la toma y el vecino ve quién va en camino. Se cierra contando qué pasó, o la cancela el vecino si fue sin querer. La administración y el jefe de seguridad leen el historial |
| Obras y contratistas | La administración carga la obra de una UF (empresa, responsable, plazo, días y horario) y su personal con el vencimiento del seguro de cada uno. El puesto encuentra al obrero por nombre o documento y lo deja entrar en un toque si está en regla; si no, dice por qué: obra vencida o terminada, fuera del día u horario, o seguro vencido. El vecino ve en el portal, en «Obras de mi UF», la obra de su UF con el personal y si cada uno puede entrar hoy |
| Eventos | El residente arma desde el portal el festejo de su UF: día, horario (puede pasar la medianoche) y la lista de invitados, pegada de a un renglón por persona, con DNI si lo sabe. Avisa a los invitados desde su WhatsApp. El puesto ve los eventos del día y deja entrar a cada invitado en un toque, desde un rato antes (una hora de fábrica, lo ajusta la administración) hasta que termina; el residente ve quién llegó. La administración y el jefe de seguridad ven los de todo el barrio en **Eventos del barrio** |
| Puesto sin internet | Con el turno abierto, el puesto guarda en la computadora el padrón vigente, los vehículos, las invitaciones (con su QR), las obras, los eventos del día, los bloqueos y quién está adentro. Si se corta la conexión, el guardia sigue buscando y registrando ingresos y salidas; al volver, lo anotado se sube solo con la hora en que pasó, y lo que no se puede verificar queda marcado para el supervisor |
| Equipos del acceso | Soporte (el super admin) da de alta en cada puesto las cámaras de patentes, los terminales faciales y los lectores de TAG (ZKTeco, Dahua o Hikvision), con la IP, el puerto, el usuario, la clave, el modelo y el número de serie de cada uno. La administración los ve y asigna los TAG a los vehículos del padrón, y carga desde el padrón la foto de cada persona para los faciales; cada facial muestra cuántas fotos tiene cargadas y cuáles faltan o fallaron. Con un guardia de turno, la barrera se abre sola para los residentes, las invitaciones con patente y el personal de obra en regla; un bloqueado no pasa y lo que no figura lo decide el guardia, que también puede abrir a mano con un motivo. Mientras no esté el agente que habla con los equipos de verdad, se prueban con un simulador |
| Sectores del barrio | La administración arma el gimnasio, la sauna, el playroom o el SUM con quiénes entran (propietarios, convivientes, inquilinos, empleados, proveedores), qué días y en qué horario, y soporte les da de alta su facial o su lector. El equipo abre solo, sin guardia, si la persona está en regla. La administración y el jefe de seguridad dejan a una persona o a toda una UF sin entrar a un sector con el motivo, y lo levantan cuando corresponde; el facial del sector deja de tener su foto. Cada sector muestra sus últimas lecturas |
| Marca del barrio | La administración carga el logo del barrio y elige sus colores; el menú del panel se pinta con ellos. Con una dirección propia, el barrio tiene su pantalla de ingreso con su nombre, su logo y sus colores (por ejemplo `/ingresar/los-robles`) |
| Paquetería | El guardia de turno anota cada paquete que llega para una UF (para quién, empresa, bultos) y le avisa al vecino desde el WhatsApp del puesto. El vecino lo ve en "Mis paquetes" del portal. Al retirarlo, el guardia anota quién se lo llevó; si se devuelve al remitente o se cargó por error, queda con el motivo. La administración ve el historial |
| Reservas de espacios comunes | La administración da de alta el SUM, las canchas o la parrilla con su horario, las horas por reserva, los días de anticipación y cuántas reservas por venir puede tener cada UF. El vecino elige el espacio y el día, ve qué está libre y reserva para su UF; de lo ajeno ve que está ocupado, no de quién. Cancela la suya antes de que empiece; la administración cancela cualquiera con motivo. El puesto ve las reservas de hoy y cuál está en uso |
| Pedidos y reclamos | El vecino escribe desde el portal por su UF (mantenimiento, seguridad, administración y expensas, convivencia u otro) y sigue la conversación. La administración, su personal y la intendencia ven la bandeja con lo pendiente, contestan, lo toman, lo dan por resuelto o lo rechazan con su motivo. Cerrado, el vecino ya no escribe ahí: abre uno nuevo |
| Rondas | La administración o el jefe de seguridad dan de alta los puntos de control, imprimen la hoja de cada uno con su QR y su código y arman recorridos con los puntos en orden y los minutos para hacerlos. El rondín o el guardia elige un recorrido en «Mi ronda» y marca cada punto con el lector o escribiendo el código; la ronda termina sola con el último punto, y cortarla antes pide el motivo. El supervisor ve las rondas de cada día, las incompletas y las demoradas |
| Presentismo | La administración o el jefe de seguridad cargan el cuadrante de la guardia: quién, en qué puesto (o sin puesto, el rondín), qué día y de qué hora a qué hora. Cada turno se compara con el que la persona abrió y cerró en el puesto: llegó tarde, se fue antes, faltó, sigue de turno, con las horas trabajadas. Los turnos que nadie planeó figuran aparte, y la planilla baja con todo para liquidar horas. El rondín toma turno desde «Mi ronda» |
| Guardia en el teléfono | El panel se instala en la pantalla de inicio del teléfono (Android o iPhone) con el nombre y el ícono de SurPass y abre sin la barra del navegador. En una pantalla táctil todo lo que se toca mide al menos 44 px, y el teclado muestra «Buscar» o «Listo» según el campo. El guardia atiende el puesto y el rondín hace sus rondas desde el teléfono, con las mismas pantallas |
| Infracciones | La guardia, el rondín o la administración labran el acta contra una UF: tipo (ruidos, velocidad, mascotas, obra fuera de horario, residuos, estacionamiento u otra), cuándo, dónde, patente y qué pasó. Los residentes de esa UF la ven en el portal y mandan su descargo una vez. La administración la resuelve: multa con monto, apercibimiento o anulada. Nada se edita |
| Encuestas y votaciones | La administración o su personal publican una pregunta con hasta diez opciones y la fecha de cierre (hasta 90 días). En una encuesta vota cada residente; en una votación, una vez por UF (en una UF alquilada, el inquilino). El voto es secreto y no se cambia. La administración ve el conteo en vivo y puede cerrar antes; los vecinos ven el resultado al cerrar, con la opción ganadora |
| Expensas | La administración o su personal liquidan el mes con el monto de cada UF (con un atajo para poner el mismo en todas), registran los pagos (transferencia, efectivo, cheque) y anulan con motivo lo cargado por error. Una multa resuelta pasa sola a la cuenta de su UF. Cada UF tiene su cuenta con el saldo, y la planilla de saldos se descarga. El vecino ve la cuenta de su UF en el portal |
| Facturación de SurPass | Consola de la plataforma: el precio de cada plan (Accesos, Accesos y guardia, Completo) por UF activa y la puesta en marcha, el abono de cada barrio (a quién se le factura: al barrio o a su organización), facturar el mes, registrar pagos, anular con motivo y descargar la planilla |
| Cobro en línea | La administración carga la cuenta de Mercado Pago del barrio (o, para probar, el cobro simulado). El vecino paga el saldo de su UF desde el portal con Mercado Pago y el pago entra solo a la cuenta de la UF cuando Mercado Pago avisa que se aprobó |
| Reglas de acceso | La administración ajusta la espera de la consulta, el tiempo para responderla y cuánto sirve una aprobación, el margen y el largo de las invitaciones, las permanencias máximas y desde cuándo entran los invitados de un evento |
| Ajustes del barrio | La administración corrige el nombre y el tipo del barrio y carga su dirección y el teléfono de la guardia, que el invitado ve en su invitación. Desde ahí llega a las reglas, la marca, los accesos, el cobro en línea, los equipos y los sectores |
| Instalación en una PC | Todo el sistema con un doble clic sobre Docker Desktop. Ver [local/LEEME.md](local/LEEME.md) |
| Instalación en un servidor | Publicado en internet con su dominio y HTTPS automático, copias diarias de la base y freno de intentos de ingreso por conexión. Ver [servidor/LEEME.md](servidor/LEEME.md) |

La fase 2 tiene la lista de bloqueo, el botón de emergencias, las obras con su personal, los
eventos con lista de invitados, el puesto sin internet y los equipos del acceso (barreras,
patentes, facial y TAG), por ahora con equipos simulados.

La fase 3 tiene la paquetería, las reservas de espacios comunes, los pedidos y reclamos, las
rondas, el presentismo de la guardia y la guardia en el teléfono.

La fase 4 tiene las infracciones al reglamento, las encuestas y votaciones, las expensas, su
cobro en línea y la consola de facturación de la plataforma. Con ella terminan las cuatro fases;
queda la prueba real en el barrio piloto.

Lo que sigue de la fase 1: la entrega 7 y la segunda parte de la 5 (la app para iOS y Android, las
notificaciones y la consulta por WhatsApp, que necesitan las cuentas de Apple, Google Play y Meta).

## Estructura

```
apps/api            API (NestJS + PostgreSQL)
  migrations/       Esquema de la base, en archivos .sql numerados
  src/db            Conexión, transacciones por barrio y migraciones
  src/auth          Contraseñas, tokens, ingreso con límite de intentos, cierre de sesión y activación de cuentas
  src/authz         Roles, ámbitos y matriz de permisos
  src/platform      Organizaciones, barrios, accesos, puestos y usuarios
  src/registry      Padrón e importación desde planilla
  src/guard         Puesto de guardia: turnos, búsqueda, lectura del DNI, ingresos, egresos y correcciones
  src/authorizations Invitaciones, autorizaciones permanentes, código QR, portal del residente y página del invitado
  src/consultations Consulta a la UF por el portal
  src/logbook       Libro de novedades
  src/announcements Comunicados y constancias de lectura
  src/reports       Reportes (movimientos, rechazos, permanencias, totales) y planillas
  src/audit         Registro de auditoría, su catálogo de acciones y su lectura
  test/             Pruebas (corren contra un PostgreSQL real)
apps/web            Panel de administración (Next.js)
  src/server        Sesión y reenvío de pedidos a la API, del lado del servidor
  src/app           Pantallas
  test/             Pruebas del lado servidor del panel
  e2e/              Recorrido completo en un navegador real (Playwright)
apps/agent          Agente del barrio: habla con las cámaras, faciales, lectores y relés Shelly
  src/drivers       Cada marca: Hikvision (ISAPI), Dahua (CGI), ZKTeco (PUSH) y Shelly (RPC)
  test/             Pruebas contra equipos y un SurPass de mentira
local/              Instalación en una PC propia con Docker
```

## Probarlo en una PC propia

Para ver el sistema funcionando sin instalar herramientas de desarrollo, seguí
[local/LEEME.md](local/LEEME.md): Docker Desktop, un doble clic y queda en `http://localhost:8080`.

## Publicarlo en un servidor

Para el piloto y los barrios, [servidor/LEEME.md](servidor/LEEME.md): un servidor Linux con Docker,
un dominio y `sh servidor/instalar.sh`. Caddy pide el certificado HTTPS solo.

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
`Host` y lo que llega de otro sitio se rechaza sin tocar la API. Las lecturas que el navegador
informa como pedidas desde otro sitio (`Sec-Fetch-Site`) también se rechazan, y nada de lo que
pasa por el panel queda guardado en el navegador salvo que la API lo marque.

Al salir, el panel le avisa a la API y el token deja de servir, aunque alguien lo haya copiado.

## Seguridad del ingreso

- Cinco contraseñas mal seguidas para el mismo correo frenan el ingreso de ese correo durante 15
  minutos, aunque después llegue la contraseña correcta. Un ingreso correcto pone la cuenta en
  cero. El freno vale igual para un correo que no existe, así no revela qué cuentas hay.
- De cada intento se guarda una huella del correo, nunca lo que se escribió. El freno queda en la
  auditoría de la plataforma (`auth.login_blocked`).
- Cada token lleva un identificador de sesión. Salir lo anota en `revoked_sessions` y la API lo
  consulta en cada pedido; la base no deja borrar un cierre que sigue vigente.
- Quien conoce el correo de alguien puede frenarle el ingreso insistiendo con contraseñas malas.
  Una sesión ya abierta no se corta. Queda pendiente sumar el límite por dirección de red cuando
  haya un proxy de confianza adelante.

## Cerrar sesiones

- Quien administra a una persona cierra todas sus sesiones desde Usuarios (**Cerrar sus
  sesiones**), con los mismos límites que el enlace para cambiar la contraseña. La contraseña no
  cambia: sube `users.session_version` y los tokens anteriores dejan de servir.
- Cada persona cierra las suyas en todos los dispositivos desde **Mi cuenta** (`auth/logout-all`).
  El panel borra la cookie solo si la API confirmó el cierre.
- Cerrar el turno cierra la sesión con la que se cerró, en la misma transacción: quien sigue en
  el puesto ingresa con su cuenta. Las otras sesiones de esa persona (su teléfono) siguen.

## Doble factor

- Obligatorio para el super admin y los administradores de organización y de barrio
  (`needsSecondFactor` en `src/authz/permissions.ts`). Quien lo tiene activado lo usa siempre,
  aunque después deje de administrar.
- Hasta activarlo, la API le responde 403 con `code: 'second_factor_required'` en todo salvo
  `me`, `logout`, `logout-all` y el alta (`@WithoutSecondFactor`); el panel lo manda a
  `/doble-factor`. Las pruebas de la API lo apagan con `requireSecondFactor: false`, que no se lee
  del entorno; `test/second-factor.spec.ts` lo prende.
- Códigos TOTP (RFC 6238: SHA-1, 6 dígitos, 30 s, uno de margen de cada lado), compatibles con
  Google Authenticator, Microsoft Authenticator y similares. La clave se guarda cifrada
  (AES-256-GCM, clave derivada de `JWT_SECRET`, atada a la cuenta) en `users.totp_secret`. Un
  código no sirve dos veces (`users.totp_last_step`).
- El ingreso va en dos pasos: con la contraseña la API devuelve un desafío firmado de 5 minutos
  (el panel lo guarda en una cookie HttpOnly) y con el código entrega la sesión. Los códigos
  equivocados cuentan para el mismo freno de cinco intentos, con su propia clave por cuenta.
- Al activarlo se entregan 10 códigos de recuperación de un solo uso (se guarda su huella) y se
  cierran las demás sesiones.
- La administración se lo quita a quien administra (mismos límites que cerrar sesiones; nunca a
  su propia cuenta). Al super admin se lo quita quien maneja la PC: `local/quitar-doble-factor.bat`
  (`pnpm reset-second-factor` con `CUENTA`). Las dos cosas se auditan y cierran sus sesiones.
- Cambiar `JWT_SECRET` deja sin servir las claves guardadas: hay que quitarlo y activarlo de nuevo.

## Recuperar la contraseña

- Quien administra a una persona genera, desde Usuarios o desde la ficha de la UF, un enlace de un
  solo uso que vence en 24 horas, y se lo hace llegar. Con el enlace (`/cambiar-clave`) la persona
  elige una contraseña nueva.
- Valen los mismos límites que para activar una cuenta (el jefe de seguridad solo para la guardia;
  quien tiene roles en otro barrio, solo el soporte). Además, nadie genera el de su propia cuenta.
- Hasta que se usa, la contraseña anterior sigue sirviendo. Al usarlo, sube la versión de sesión de
  la persona (`users.session_version`, que viaja en el token) y se cierran todas sus sesiones;
  también se levanta el freno por intentos fallidos.
- Los enlaces de activación y de cambio viven en `account_activations` con su `purpose`: uno no
  sirve por el otro.

## Cómo se aíslan los barrios

Toda tabla con datos de un barrio lleva `community_id` y una política de seguridad por fila en
PostgreSQL. La API se conecta con un rol sin privilegios y fija el barrio de cada operación dentro
de una transacción (`Database.withCommunity`). Sin barrio en contexto esas tablas se ven vacías, y
la base rechaza escribir una fila a nombre de otro barrio. Un error de programación en la API no
alcanza para cruzar datos entre barrios.

## Reglas del puesto de guardia

- Sin turno abierto en un puesto no se registra nada. Todo movimiento guarda puesto, guardia y hora.
- Un vínculo vigente con la UF (propietario, conviviente, inquilino, empleado, proveedor) alcanza
  para entrar a esa UF. Sin vínculo vigente, decide un residente de la UF: el guardia lo llama y
  deja asentado quién atendió y si aprobó o rechazó.
- Un rechazo frena nuevos intentos de la misma visita a la misma UF durante 12 horas, aunque otro
  residente diga que sí. Solo un supervisor lo pasa por alto, con motivo escrito.
- Si quien entra figura adentro sin salida, el sistema avisa. Si el guardia confirma, se cierra la
  permanencia anterior con una salida marcada como no registrada en su momento.
- Delivery y servicio tienen permanencia máxima (60 y 240 minutos de fábrica, ajustables en la
  configuración del barrio). Las excedidas aparecen primero en "Adentro ahora".
- Movimientos, consultas y fotos son de solo agregado en la base, también para su dueño. Una
  corrección o una anulación es un registro nuevo que apunta al anterior.
- El puesto se actualiza solo cada 2 segundos, así lo que registra un puesto aparece en los demás.
- Tablero del puesto: el guardia elige con un toque qué entra (visita, proveedor, delivery,
  servicio o personal de obra) y si llega a pie o en vehículo. En vehículo se anota la patente y
  aparte cómo es (`movements.vehicle`: marca, modelo y color); un vehículo sin patente se rechaza.
  La salida copia el vehículo del ingreso. Migración 032.
- Esperados hoy (`guard/expected`, quien registra movimientos): las invitaciones que sirven hoy,
  con `?lotId=` para una UF. Al elegir la UF de una visita, la ficha muestra las de esa UF.
- Cuando un vecino llama para avisar que viene alguien, el guardia de turno carga una invitación
  de un día y un ingreso a nombre de quien avisó (`guard/phone-invitations`, `channel =
  'guard_phone'`). Tiene que ser residente vigente de la UF; el guardia lo busca por nombre, UF o
  teléfono (`guard/authorizers`). El vecino la ve en el portal y la
  puede anular. Se audita como `authorization.phone_create`.
- Carriles y faciales: cada equipo del puesto con lo último que leyó y su botón para abrir.
- Toque de queda: en Reglas de acceso, la hora desde la que no puede seguir adentro cada tipo
  (visitas, delivery, servicios, proveedores y personal de obra, empleados de las UF); de fábrica
  ninguno tiene. La administración le pone una hora propia a un empleado o proveedor del padrón
  (`persons.curfew_time`), que manda sobre la de su tipo. Un residente nunca tiene. Empieza entre
  las 12:00 y las 05:00 y corre hasta las 6 de la mañana: lo que entra de madrugada cuenta para la
  noche anterior (`curfew_start` en la base). La hora queda fija al entrar (`movements.curfew_at`,
  también sin conexión y desde los equipos); quien la pasó va primero en "Adentro ahora", en rojo,
  con aviso arriba y su contador. La ficha de ingreso la muestra antes de registrar
  (`guard/curfew`). Migración 033.
- Seguros y ART con su archivo: a cada obrero de una obra y a cada empleado o proveedor del padrón
  se le cargan los seguros que presenta, cada uno con su PDF o foto (hasta 2 MB; la foto se achica
  a 1800 px), aseguradora, póliza y vencimiento (`insurance_documents`, de solo agregado: quedan
  vencidos y vigentes). El archivo se abre solo por la API con `Cache-Control: private, no-store`
  (`insurance-documents/:id/file`). Si el seguro nuevo vence después, renueva el del obrero
  (`work_workers.insurance_until`). En el puesto, la ficha de un empleado o proveedor dice hasta
  cuándo tiene seguro o desde cuándo está vencido; avisa, no frena. Se audita como
  `insurance.upload`. Migración 034.

## Reglas de la consulta a la UF

- Por una visita sin invitación el guardia consulta a la UF. Si algún residente vigente de la UF usa
  el portal, puede consultar por ahí; si no, llama por teléfono como siempre.
- La consulta lleva nombre, tipo de ingreso, patente, acompañantes, observaciones y foto. El
  documento de la visita no viaja al portal.
- Responde cualquier residente vigente de la UF (titular, conviviente o inquilino) con su cuenta
  activa. Vale la primera respuesta; el resto se entera de quién respondió.
- La guardia espera 60 segundos antes de llamar por teléfono (`consultationTimeoutSeconds` en la
  configuración del barrio, entre 15 y 600). La consulta se puede responder desde el portal
  durante 10 minutos (`consultationAnswerMinutes`, entre 2 y 60); al asentar una respuesta por
  teléfono, el puesto la retira.
- Una aprobación sirve para un solo ingreso, de esa visita a esa UF, durante 30 minutos
  (`approvalValidMinutes`, entre 5 y 240; la base la lee con `ruleSql`). El
  ingreso guarda la foto y el tipo con los que se consultó.
- Un rechazo desde el portal vale lo mismo que uno por teléfono: frena a esa visita 12 horas y solo
  un supervisor lo pasa por alto. El puesto lo sigue viendo 10 minutos entre sus consultas.
- La respuesta queda asentada como una consulta más, con el canal (portal o teléfono), y se ve en
  Movimientos y en los movimientos de la UF.
- El portal pregunta cada 3 segundos si hay consultas. Tiene que estar abierto: el aviso con el
  teléfono bloqueado llega con la app (segunda parte de la entrega).

## Reglas del libro de novedades y del traspaso de turno

- Escribe quien tiene un turno abierto. Cada novedad lleva tipo (novedad, incidente o
  mantenimiento), texto y hasta 3 fotos, y queda con el puesto, el guardia y la hora.
- Una novedad no se edita ni se borra: si hay algo que aclarar, se escribe otra.
- Desde el puesto se leen las novedades de las últimas 48 horas, de todos los puestos del barrio.
  La administración y el jefe de seguridad leen todo el libro, por fechas, puesto y tipo.
- Al cerrar el turno, el guardia puede dejar una nota para quien sigue. Quien toma ese puesto ve
  la nota y las novedades del turno anterior, y deja constancia de que las leyó. La constancia se
  deja una sola vez y la administración la ve en el libro.

## Reglas de los comunicados

- Publica la administración (`announcements.publish`). Un comunicado sale en el momento o queda
  programado hasta con un año de anticipación.
- Lo leen los residentes del barrio con cuenta activa, en su portal. Los guardias no los reciben.
- Al abrirlo queda como leído; la administración ve quién lo leyó y quién falta, con sus UF.
- Un comunicado no se edita. Se puede retirar: deja de verse en el portal y queda en el historial.
- El aviso llega con el portal abierto. El correo y la notificación en el teléfono son parte de la
  segunda mitad de la entrega 5.

## Correcciones del padrón, accesos y puestos

- Los datos de una persona (nombre, documento, nacimiento, teléfono, correo) los corrige quien
  administra el padrón (`registry.manage`). La auditoría anota qué datos cambiaron, no sus valores.
- La vigencia de un vínculo se corrige sin quitar a la persona de la UF. Un inquilino no puede
  quedar sin fecha de fin.
- Borrar a una persona es para una carga hecha por error: no se puede si tiene cuenta del portal
  (primero se le quita el acceso en Usuarios) ni si tiene movimientos, consultas o invitaciones.
  En ese caso se la quita de la UF y su historia queda.
- Un vehículo o una mascota se corrigen o se quitan. Los movimientos ya registrados guardan su
  propia patente, así que no cambian.
- Un acceso o un puesto no se borran: se dan de baja (`retired_at`) y se pueden reactivar. Dado de
  baja, un puesto deja de ofrecerse a la guardia y no admite turnos nuevos. No se da de baja un
  puesto con un guardia de turno ni un acceso con puestos activos. Lo hace quien configura el
  barrio (`community.configure`).

## Reportes, auditoría y reglas de acceso

- El reporte de movimientos busca por período (hasta un año), UF, persona, patente, guardia,
  sentido y tipo. Sin fechas trae los últimos 7 días. Muestra la última versión de cada
  movimiento corregido. En pantalla se ven los 500 más nuevos; la planilla trae hasta 10.000.
- Rechazos (`reports/rejections`): consultas que la UF rechazó, por teléfono o desde el portal, e
  intentos frenados por la lista de bloqueo. Estos salen de la auditoría (`block.hit`), que desde
  ahora guarda también el documento y la patente de quien quiso entrar.
- Permanencias excedidas (`reports/overstays`): ingresos con tope (delivery y servicio) que
  salieron después del tope o siguen adentro pasado el tope, contados por el día del ingreso. La
  salida que vale es la última versión, así una corrección puede dejarla a tiempo.
- Totales (`reports/totals`): ingresos, egresos, rechazos, frenados por bloqueo y permanencias
  excedidas de cada día del período (con los días en cero), y movimientos por puesto y por tipo.
  Los anulados no cuentan. Los tres reportes piden `movements.view_all`, como el de movimientos.
- La planilla es un CSV con punto y coma que Excel abre directo. Lo que empieza con `=`, `+`, `-`
  o `@` se escribe como texto, para que nadie meta una fórmula por el nombre de una visita. Cada
  descarga queda en la auditoría con sus filtros y la cantidad de filas.
- La auditoría se lee de a 100 entradas. La administración la ve entera (`audit.view`); el jefe de
  seguridad ve solo lo de la guardia (`audit.view_security`). Cada acción que se audita tiene su
  nombre en castellano en `src/audit/audit-catalog.ts`, y una prueba falla si falta alguna.
- Las reglas de acceso las cambia quien configura el barrio (`community.configure`): espera antes
  de llamar por teléfono (15 a 600 s), margen de una invitación (0 a 12 h), largo máximo de una
  invitación (1 a 365 días) y permanencia máxima de delivery y de servicio. Rigen desde que se
  guardan, para lo que se registre de ahí en adelante, y el cambio queda en la auditoría.

## Reglas de las invitaciones

- Hay tres tipos. **Un día:** un solo ingreso, ese día, con 3 horas de margen antes y después.
  **Varios días:** entre dos fechas, sin límite de ingresos, hasta 30 días. **Permanente:** días de
  la semana y horario, con o sin fecha de fin. El margen y el máximo de días se ajustan en la
  configuración del barrio (`invitationMarginHours`, `maxInvitationDays`).
- Invitan el titular, el conviviente y el inquilino, cada uno para las UF donde es residente
  vigente. Las permanentes las crea solo el titular.
- Una invitación la anula quien la creó o el titular de la UF, y deja de valer al instante. También
  deja de valer sola si quien la creó ya no es residente vigente de la UF.
- El invitado recibe su QR recién cuando la invitación tiene un documento, cargado por el residente
  o por él mismo. El documento se carga una sola vez; la patente se puede cambiar.
- El QR lleva el identificador de la credencial, el barrio, el vencimiento y una firma Ed25519. No
  lleva datos personales. La guardia lo lee con el lector, que escribe el texto como un teclado, y
  el servidor verifica la firma y el estado. La clave de la firma se deriva de `JWT_SECRET`.
- Con una autorización vigente no hace falta consultar a la UF. Si el documento o la patente no
  coinciden con lo declarado, el ingreso sigue y queda marcado para el supervisor en Movimientos.
- El residente ve los movimientos de su UF de los últimos 60 días, sin números de documento.

## Reglas del grupo familiar de la UF

- El grupo lo arma el titular de hoy: el propietario, o el inquilino mientras la UF está alquilada.
  Suma a su familia (conviviente) y al personal de la casa (empleado); los dos entran por padrón,
  sin consulta. A su familia le puede dar portal: crea la cuenta y recibe el enlace de activación
  para mandárselo. El personal de la casa no tiene portal.
- Cada miembro queda con un vínculo que apunta al de su titular (`lot_links.household_link_id`).
  Los dos propietarios de una UF comparten el grupo; del lado del inquilino se ve solo el de los
  contratos que rigen hoy.
- Si el titular deja de regir, su grupo también. El grupo del inquilino dura lo que dura su
  contrato: si la administración lo extiende, el grupo lo acompaña.
- Mientras rige un contrato de alquiler, el propietario y su grupo no figuran como residentes: no
  entran por padrón, no invitan, no reciben consultas y sus invitaciones dejan de valer. Vuelven
  solos cuando vence el contrato. Quien cargó la administración sin grupo sigue con sus fechas.
- La regla vive en la base, en `lot_link_current` (migración 013), y la usa toda consulta que
  pregunta si un vínculo rige (`linkIsCurrent`).
- Desde el portal no se suma a alguien que ya está en el padrón del barrio (lo hace la
  administración), ni se usa un correo que ya tiene cuenta. El titular genera un enlace nuevo solo
  para cuentas sin activar que no tienen otro rol.

## Reglas de la lista de bloqueo

- La cargan la administración y el jefe de seguridad (`blocklist.manage`). La guardia no la
  administra: la ve en la búsqueda del puesto.
- Un bloqueo frena por documento, por patente o por persona del padrón. Con el nombre solo no se
  carga, porque dos personas pueden llamarse igual. En la búsqueda sí aparece también por nombre,
  para que el guardia lo vea aunque todavía no le pidió el documento.
- Mientras rige (no se levantó y no pasó su fecha de fin, contada en hora de Argentina), la API
  rechaza el ingreso y la consulta a la UF de esa persona o patente, aunque tenga invitación o
  figure en el padrón. Cada intento frenado queda en la auditoría (`block.hit`).
- Un bloqueo no se edita ni se borra. Se levanta una sola vez, con motivo, y queda en la historia
  con quién lo cargó y quién lo levantó (`block_list_entries` y `block_list_lifts`, de solo
  agregado, migración 014).

## Reglas del botón de emergencias

- Avisa un residente vigente de la UF (`emergencies.raise`, con `residentLink`): el propietario,
  su familia o el inquilino. Mientras la UF está alquilada, el propietario no avisa por ella.
- Una UF tiene una sola emergencia abierta a la vez. Si alguien de la casa vuelve a apretar, o
  aprietan dos a la vez, la API devuelve la que ya está (`repeated`) en lugar de crear otra.
- La guardia (`emergencies.respond`) ve las que no están cerradas en el puesto, que pregunta cada
  3 segundos. La toma una sola persona, con turno abierto ("Voy en camino"); antes de tomarla no
  se cierra. Al cerrarla se elige si fue atendida o falsa alarma y se cuenta qué pasó.
- El residente la cancela mientras no esté cerrada; queda como "Cancelada por quien avisó".
- Nada se edita ni se borra: el estado sale de `emergency_acknowledgements` y
  `emergency_closures`, de solo agregado (migración 015). La administración y el jefe de seguridad
  ven el historial (`emergencies.view_all`).
- El aviso llega mientras el puesto tiene el panel abierto. Sin app ni notificaciones todavía,
  el portal recuerda llamar también al 107, al 911 o al 100.

## Reglas de obras y contratistas

- La cargan la administración y su personal (`works.manage`): una obra por UF, con empresa,
  responsable opcional, plazo (hasta dos años), días de la semana y horario. Se le cambia el plazo,
  el horario y el responsable; no se borra: se da por terminada, con motivo, y ya no entra nadie.
- El personal de la obra va con documento (obligatorio, no se repite en la misma obra) y la fecha
  hasta la que tiene seguro. El seguro se renueva; a quien deja de trabajar se lo quita y queda en
  la historia.
- El puesto encuentra al obrero por nombre o documento. Entra solo si la obra está en curso, es
  día y hora de trabajo en hora de Argentina y su seguro no venció. Si no, la API rechaza el
  ingreso con el motivo (`usableWorker` en `src/works/work-data.ts`), y la lista de bloqueo
  también lo frena.
- El ingreso queda como movimiento de proveedor con `basis = 'work'` y apunta al obrero
  (`work_worker_id`); una corrección conserva ese vínculo. Tablas `works` y `work_workers`,
  migración 016.

## Reglas de los eventos

- Lo arma un residente vigente de la UF desde el portal (`invitations.create`, con `residentLink`):
  día (hasta 90 días antes), hora de comienzo y de fin. Si la de fin es menor, termina al día
  siguiente; un evento dura como mucho 24 horas. Lleva hasta 300 invitados, con DNI opcional y sin
  repetir el mismo DNI.
- Lo modifican quien lo armó o el titular de hoy (propietario, o inquilino si la UF está
  alquilada): sumar o quitar invitados y cancelarlo. Terminado o cancelado, ya no se modifica.
  Nada se borra: el evento se cancela (`cancelled_at`) y a un invitado se lo quita (`removed_at`).
- El puesto ve los eventos del día que no terminaron (`guard/events`) y encuentra a cada invitado al
  buscar por nombre o DNI. Entra como visita con `basis = 'event'` (`usableEventGuest` en
  `src/events/event-data.ts`), sin consultar a la UF, desde `eventEarlyEntryMinutes` antes del
  comienzo (una hora de fábrica, entre 0 y 240 minutos) hasta el final. Si en la lista no tiene DNI, el guardia anota el que muestra; si lo tiene, tiene que
  coincidir. La lista de bloqueo también frena a un invitado.
- Como una invitación, el evento vale mientras quien lo armó siga siendo residente de la UF.
- La administración, su personal y el jefe de seguridad ven los eventos de todo el barrio
  (`events.view_all`, `GET communities/:id/events`, pantalla **Eventos del barrio**): por día de
  comienzo, sin fechas de hoy a 30 días, también los cancelados, con la lista. Solo los leen.
- Tablas `events` y `event_guests` (migración 017). El ingreso apunta al invitado
  (`event_guest_id`) y en movimientos y planillas se lee "Evento de" quien lo armó.

## Reglas del puesto sin internet

- Con el turno abierto, el puesto baja el paquete del puesto (`GET guard/offline-package`, con
  `movements.register` y `Cache-Control: private, no-store`): UF, personas con un vínculo vigente
  (con teléfono), sus vehículos, las invitaciones vigentes o por empezar (de ayer a mañana) con las
  credenciales de su QR, el personal de obras en plazo, los invitados de los eventos de hoy, los
  bloqueos vigentes y quién está adentro. Cada descarga se audita (`guard.offline_package`). El
  panel lo renueva cada 30 minutos y lo guarda en `localStorage`, por barrio.
- Sin conexión, el panel busca en el paquete (`src/lib/offline.ts`), lee el DNI y el QR igual que
  la API (sin verificar la firma del QR) y anota cada ingreso o salida con un `clientId` (UUID) y la
  hora de la computadora. No deja anotar a alguien bloqueado. La visita que no figura entra con la
  autorización telefónica de un residente vigente de la UF, como en línea.
- Al volver la conexión, sube lo anotado (`POST movements/offline`, hasta 200 por envío). La API
  procesa cada registro aparte (un punto de guardado por registro) y contesta por cada uno:
  `recorded`, `flagged` (registrado y marcado para revisar), `already` (ya subido: reintentar no
  duplica, por `movements.offline_client_id` único), `skipped` (una salida que ya estaba) o
  `rejected` (con el motivo).
- Lo que la API no puede verificar al subirlo (por ejemplo, una invitación anulada mientras
  tanto) se registra igual, porque la persona ya entró: `basis = 'offline'`, revisión
  `offline_unverified` y el motivo en las notas. Si tenía un bloqueo, revisión `offline_blocked` y
  el intento en la auditoría (`block.hit` con `offline: true`). Las reglas de horario se miran a la
  hora de la subida, así que un ingreso en regla puede quedar marcado.
- Se rechaza lo que tiene una hora posterior a la subida (más de 2 minutos), lo de hace más de 72
  horas y lo registrado fuera de un turno de quien lo sube. Mientras hay algo por subir no se
  cierra el turno.
- Al salir del sistema se borra todo lo guardado sin conexión (`forgetOfflineData`).
- Sin un service worker, la página no se puede volver a abrir sin conexión: hay que dejarla
  abierta. Lo anotado sí sobrevive a cerrar el navegador.
- Migración 018. En movimientos se ve la etiqueta "Sin conexión" (`recordedOffline`).

## Reglas de los equipos del acceso

- Un equipo (`devices`) es una cámara de patentes, un terminal facial o un lector de TAG de
  ZKTeco, Dahua o Hikvision, en un puesto y en un sentido (entrada o salida). Lo da de alta, lo
  configura, le genera la clave y lo prueba con el simulador solo soporte (`devices.manage`, el
  super admin, decisión de Matías). La administración de la organización y del barrio y el jefe de
  seguridad lo ven (`devices.view`), sin los datos de conexión. No se borra: se da de baja
  (`retired_at`) y se reactiva; dado de baja no recibe lecturas.
- Datos de conexión de cada equipo (migración 035): IP o nombre en la red, puerto, usuario, clave
  del aparato, modelo y número de serie. La clave va cifrada (`DeviceSecrets`, AES-256-GCM con
  clave derivada de `JWT_SECRET`, atada al barrio y al equipo) y nunca vuelve al panel: solo dice
  si hay una. Se corrigen con `POST devices/:id/connection` (sin mandar la clave queda la de
  antes; vacía se borra) y se auditan (`device.configure`, sin la clave). El agente del barrio los
  pide al arrancar con la clave del equipo (`GET device-agent/config`, `Cache-Control: no-store`),
  con la clave del aparato descifrada porque la necesita para entrar.
- Cada equipo tiene una clave (`sp.<barrio>.<equipo>.<secreto>`) que se muestra una sola vez; la
  base guarda solo su huella SHA-256. Generar una nueva invalida la anterior. Con esa clave, el
  agente del barrio manda lo que leyó (`POST device-agent/reads`, encabezado `x-device-key`) y
  recoge las órdenes de abrir (`GET device-agent/commands`, que las marca entregadas). Son rutas
  sin sesión de usuario: sin una clave vigente de un equipo en servicio responden 401.
- La API decide con cada lectura (`processRead` en `src/devices/device-reads.ts`) y la guarda en
  `device_reads`, de solo agregado, con la decisión: `opened` (abrió y registró el movimiento),
  `guard` (lo decide el guardia), `refused` (bloqueado, y el intento se audita como `block.hit`),
  `no_shift` (no hay guardia de turno en el puesto: la barrera no se abre sola) o `repeat` (la
  misma lectura abrió hace menos de 60 segundos).
- Al entrar abre para: un residente vigente de la UF por su patente, su TAG o su documento (el
  facial reconoce a la persona por su DNI); una invitación vigente con esa patente
  (`usableAuthorization`); y personal de obra en regla, por documento (`usableWorker`). Al salir,
  registra la salida de quien está adentro con esa patente o documento, o de un residente. El
  movimiento queda con el método `plate`, `face` o `tag` y a nombre del guardia de turno; la
  auditoría (`movement.entry`) lleva el equipo y no un usuario.
- Los TAG (`vehicle_tags`) los asigna la administración (`tags.manage`) a un vehículo del padrón; un número activo vale para un solo
  vehículo del barrio. Se quitan (`removed_at`), no se borran.
- El puesto ve las lecturas de sus equipos de las últimas 12 horas (cada 3 segundos) y abre a mano
  solo los equipos de su puesto, siempre con un motivo, que se audita (`device.open`).
- El simulador del panel (`POST devices/:id/simulate`) pasa por las mismas reglas que una lectura
  real y queda marcado como simulado.
- Migración 019.

## Fotos del padrón para los faciales

- Cada persona del padrón tiene a lo sumo una foto (`person_photos`, migración 036): un JPEG de
  hasta 200 KB, el tope de las bibliotecas de caras de los terminales. El panel la achica a 640 px
  y baja la calidad hasta que entra. La carga y la quita quien corrige el padrón
  (`registry.manage`), desde **Corregir datos** en la UF; la ve también la guardia. Cambiarla
  reemplaza la anterior y quitarla la borra de verdad: es un dato biométrico y no se guarda más de
  lo necesario. Las dos cosas se auditan (`person.photo_upload`, `person.photo_remove`). Se sirve
  solo por la API (`GET persons/:id/photo`, `Cache-Control: private, no-store`).
- Quiénes van a los faciales (`FACE_ROSTER` en `src/devices/face-roster.ts`): personas con foto,
  documento (el facial reconoce por DNI) y un vínculo vigente con una UF activa, sin un bloqueo
  vigente. Un facial de un sector lleva además solo a quienes ese sector deja entrar (ver Reglas de
  los sectores).
- El agente pide la lista de su facial (`GET device-agent/faces`: persona, DNI, nombre y foto),
  baja cada foto (`GET device-agent/faces/:photoId`, solo las de su lista) y avisa qué hizo
  (`POST device-agent/faces/report`: `loaded` con la foto que cargó, `removed` o `failed` con el
  motivo, hasta 500 por vez). Los avisos (`face_syncs`) son de solo agregado.
- El estado de una persona en un facial sale de su último aviso (`FACE_STATUS`): cargada si el
  agente cargó la foto de hoy, con error, por cargar (también cuando cambió la foto) o por quitar
  (ya no va y figura cargada). **Equipos** lo muestra en cada facial (`GET devices/:id/faces`, con
  `devices.manage` o `devices.view`) y la ficha de la persona dice en cuántos faciales está.
- El vecino carga la suya desde el portal (**Mi foto para el facial**, `faces/mine`, acción
  `faces.upload_own`) la primera vez, si es residente vigente de una UF activa; para cambiarla se
  la pide a la administración, así nadie pone la cara de otro en su ficha. Hasta que la carga, el
  portal le muestra un aviso arriba.
- Foto apta: la API pide JPEG de hasta 200 KB con el lado más corto de al menos 320 px (lo lee del
  encabezado, `jpegSize`). El panel la recorta vertical 3:4 a 480 × 640 y revisa luz, contraste y
  nitidez (`src/lib/face-check.ts`) y, si el navegador sabe buscar caras (`FaceDetector`), que haya
  una sola, cerca y centrada. Si no sirve dice por qué; el vecino tiene que sacar otra y la
  administración puede guardarla igual.
- Soporte simula la carga (`POST devices/:id/faces/simulate`): anota como cargado lo pendiente y
  como quitado lo que sobra, marcado como simulado y auditado (`device.faces_simulate`).

## Reglas de los sectores

- Un sector (`sectors`, migración 037) es un lugar del barrio con su propio facial o lector:
  gimnasio, sauna, playroom, SUM. Lleva quiénes entran (`audience`: propietarios, convivientes,
  inquilinos, empleados, proveedores; de fábrica, los tres residentes), qué días (0 es domingo) y,
  si no abre todo el día, de qué hora a qué hora (en hora de Argentina; puede pasar la medianoche).
  Lo arma, corrige, da de baja y reactiva la administración (`sectors.manage`); no se borra.
- Un equipo va en un puesto del acceso o en un sector, uno de los dos (`devices_post_or_sector`).
  Lo da de alta soporte, igual que los del acceso, eligiendo **Puesto o sector**.
- Bloqueo por sector (`sector_blocks`, de solo agregado): a una persona del padrón o a toda una
  UF, con motivo y fecha de fin opcional. Lo cargan y lo levantan (con motivo, una vez:
  `sector_block_lifts`) la administración y el jefe de seguridad (`sectors.block`). Todo se audita
  (`sector.*`, `sector_block.create`, `sector_block.lift`).
- Lo que lee un equipo de sector lo decide `decideSectorRead` (`src/sectors/sector-rules.ts`), sin
  guardia ni turno y sin movimiento del acceso: la salida abre a cualquiera del padrón; la entrada
  pide, en este orden, que la persona sea de quienes entran, que no tenga un bloqueo del barrio
  (`block.hit`), que ni ella ni sus UF vigentes estén bloqueadas en el sector
  (`sector_block.hit`) y que el sector esté abierto. Cada lectura queda en `device_reads` con el
  motivo.
- El facial de un sector carga solo a quienes pueden entrar: un bloqueo o un cambio de quiénes
  entran deja su foto por quitar en ese facial.
- La pantalla **Sectores** muestra cada sector con sus equipos, sus bloqueos y las últimas
  lecturas.

## Ajustes del barrio

- **Ajustes del barrio** (`community.configure`) junta todo lo que se ajusta del barrio. Ahí se
  cambian el nombre, el tipo (barrio, country, club), la dirección y el teléfono de la guardia
  (`communities.address`, `guard_phone`, migración 039; `GET/PUT communities/:id/profile`,
  auditado como `community.profile_update`). El invitado ve la dirección (con enlace al mapa) y
  el teléfono en su página.
- Lo que antes era fijo pasó a ser regla del barrio, en Reglas de acceso: tiempo para responder
  la consulta, validez de una aprobación y entrada a un evento antes de que empiece.

## Marca del barrio

- La administración del barrio y soporte (`community.configure`) eligen en **Marca del barrio** el
  logo, el color principal, el color de acento y la dirección de la pantalla de ingreso propia
  (`/ingresar/<dirección>`). Sin nada elegido, el barrio usa la marca de SurPass.
- Los colores viven en `communities` (`brand_color`, `accent_color`, migración 038). El principal
  va de fondo en el menú y en el ingreso con texto claro encima: la API exige contraste de al
  menos 4,5 con ese texto y de 3 entre el acento y el principal (`src/platform/brand.ts`).
- La dirección de ingreso (`login_slug`) es única entre barrios: minúsculas, números y guiones,
  de 3 a 40 caracteres, sin las palabras reservadas del panel.
- El logo es un PNG de hasta 300 KB y de 64 a 2000 px de lado (`community_logos`, uno por barrio,
  con aislamiento por barrio); el panel lo convierte y lo achica a 512 px. Lo ve cualquiera con un
  rol en el barrio (`GET communities/:id/brand/logo`). `logo_version` cambia con cada carga y va en
  la dirección de la imagen.
- La pantalla de ingreso del barrio usa dos rutas públicas que devuelven lo mínimo:
  `GET public/brand/:dirección` (nombre, colores, versión del logo) y `GET public/brand/:dirección/logo`.
- Todo cambio se audita (`community.brand_update` con lo que cambió, `community.logo_upload`,
  `community.logo_remove`).

## Reglas de la paquetería

- Recibe y entrega quien tiene `parcels.receive` (guardia, supervisor y jefe de seguridad), con un
  turno abierto. Ven lo que espera y el historial también quienes tienen `parcels.view_all`
  (administración, su personal y el jefe de seguridad). El vecino tiene `parcels.view_own_lot`.
- Un paquete (`parcels`) es para una UF y lleva para quién, como dice la etiqueta (puede no estar
  en el padrón), la empresa, qué es y los bultos (1 a 20). Queda el turno y el puesto donde se
  recibió.
- Lo que espera lo ven todos los puestos del barrio, el más viejo primero, con los teléfonos de
  los residentes vigentes de la UF (el titular primero) para avisar por WhatsApp. En una UF
  alquilada se avisa al inquilino.
- Sale de la guardia una sola vez (`parcel_handoffs`, único por paquete): lo retiran (con quién),
  se devuelve al remitente o se anula porque se cargó por error (los dos con motivo). Paquetes y
  salidas no se editan ni se borran; todo se audita (`parcel.receive`, `parcel.hand_off`).
- El vecino ve los paquetes de sus UF vigentes: lo que espera y lo que salió en los últimos 30
  días, sin los teléfonos ni los nombres de la guardia.
- Migración 020.

## Reglas de las reservas de espacios comunes

- Los espacios (`amenities`) los arma quien tiene `amenities.manage` (administración y su
  personal): nombre único entre los que están en servicio, horario dentro del día (hora de
  Argentina), horas por reserva (1 a 24), días de anticipación (1 a 90) y reservas por venir por
  UF (1 a 10). No se borran: se dan de baja (`retired_at`) y se reactivan; dado de baja no se
  ofrece ni se reserva.
- Reserva un residente vigente de la UF (`amenities.book` y `residentLink`), de media hora en
  media hora, dentro del horario, sin pasar las horas por reserva, en el futuro y dentro de la
  anticipación. Dos reservas vigentes de un espacio no se pisan: lo asegura la base con una
  restricción de exclusión (`amenity_bookings_no_overlap`, con `btree_gist`), y la API además
  ordena los pedidos con un candado por espacio para respetar el tope por UF.
- Una reserva no se mueve ni se borra: se cancela una vez (la API solo puede escribir las
  columnas de la cancelación). La cancela un residente de la UF antes de que empiece, con motivo
  opcional, o la administración en cualquier momento, con motivo.
- De un día, el vecino ve lo ocupado; de quién es, solo lo de sus UF. Ve sus reservas por venir y
  las de los últimos 30 días, también las canceladas y por qué.
- El puesto con turno abierto ve las reservas de hoy (`guard/bookings`, quien registra
  movimientos): espacio, UF, horario, quién reservó, la nota y si está por empezar, en uso o
  terminada. Las canceladas no aparecen.
- Todo se audita en el área "Reservas". Migración 021.

## Reglas de los pedidos y reclamos

- Escribe un residente vigente de la UF (`requests.create` y `residentLink`): tipo, asunto y qué
  pasa. Lo atienden quienes tienen `requests.manage`: la administración, su personal y la
  intendencia (rol `maintenance`, que entra directo a la bandeja).
- El pedido y sus mensajes no se editan ni se borran (`requests` y `request_updates`, de solo
  agregado). El estado no se guarda aparte: sale del último mensaje que lo cambió y, sin ninguno,
  está abierto.
- Solo quien atiende pedidos cambia el estado (abierto, en curso, resuelto, rechazado). Todo
  mensaje lleva texto, así un rechazo siempre dice por qué. El vecino escribe con su nombre del
  padrón.
- Resuelto o rechazado, el pedido está cerrado: nadie escribe más salvo que la administración lo
  vuelva a abrir. La API ordena los mensajes de un pedido con un candado para que nadie escriba
  sobre uno que se acaba de cerrar.
- El vecino ve los pedidos de sus UF vigentes, sea quien sea que los escribió; otra UF responde
  que no existe. La bandeja muestra lo pendiente, el más viejo primero, o todo, con lo pendiente
  arriba.
- Todo se audita en el área "Pedidos y reclamos". Migración 022.

## Reglas de las rondas

- Los puntos de control (`checkpoints`) y los recorridos (`patrol_routes`) los arman quienes
  tienen `patrols.manage`: la administración y el jefe de seguridad. Un recorrido lleva de 1 a 50
  puntos en servicio, sin repetir, en el orden en que se recorren, y de 5 a 480 minutos. Se
  cambian y se dan de baja (`retired_at`); un punto que está en un recorrido en servicio no se da
  de baja hasta sacarlo.
- El código de un punto (PC y ocho letras o números) no se guarda: sale del secreto del servidor,
  del punto y de su versión (`CheckpointCodes`, clave derivada de `JWT_SECRET`). Cambiar el
  código pasa el punto a la versión siguiente y el impreso deja de valer. La guardia nunca ve los
  códigos en pantalla: los lee en el lugar.
- Hacen rondas quienes tienen `patrols.walk` (rondín, guardia, supervisor y jefe), una a la vez
  por persona. La ronda guarda lo que pedía el recorrido al empezar, así cambiarlo después no la
  cambia. Si quien la hace tiene un turno abierto, queda unida a ese turno; el rondín puede no
  tener puesto.
- Cada punto se marca una vez por ronda y solo si es de esa ronda. Con el último, la ronda
  termina sola como completa; terminarla antes pide el motivo y queda incompleta. Pasados sus
  minutos figura demorada. Rondas, marcas y finales son de solo agregado.
- El supervisor, el jefe y la administración (`patrols.view_all`) ven las rondas de cada día, en
  hora de Argentina. Todo se audita en el área "Guardia". Migración 023.

## Reglas del presentismo

- El cuadrante (`duty_slots`) lo arman quienes tienen `attendance.manage`: la administración y el
  jefe de seguridad. Se carga solo a gente de la guardia del barrio (jefe, supervisor, guardia y
  rondín), en un puesto en servicio o sin puesto. Si la hora de salida es igual o anterior a la de
  entrada, el turno termina al día siguiente; dura hasta 24 horas.
- Una persona no tiene dos turnos que se pisen: lo asegura la base (`duty_slots_no_overlap`, con
  `btree_gist`). Un turno no se edita ni se borra: se quita del cuadrante (`cancelled_at`).
- Cómo se cumplió cada turno no se guarda: sale de los turnos que la persona abrió y cerró
  (`shifts`) que pisan ese horario, con el reloj de la base. Llegó con el primero y se fue con el
  último; las horas trabajadas suman la duración de esos turnos. Hay 10 minutos de margen para
  llegar y para irse. Sin ningún turno, pasados los 10 minutos, faltó; antes, está por venir.
- Los turnos que alguien abrió sin tener uno en el cuadrante a esa hora figuran aparte.
- El rondín (`patrols.walk`) toma y cierra turno para figurar; no lee el traspaso ni deja nota en
  el libro. La planilla (CSV) va hasta 31 días y su descarga se audita. Todo se audita en el área
  "Guardia". Migración 024.

## Reglas de las infracciones

- Labran actas quienes tienen `infractions.report`: la guardia, el rondín, el supervisor, el jefe,
  la administración y su personal. El acta va contra una UF, de hasta 30 días atrás y nunca
  futura (5 minutos de margen por relojes desparejos). Para elegir la UF, quien labra ve solo los
  números (`infractions/lots`).
- Ven las actas del barrio la administración, su personal y el jefe (`infractions.view_all`). Los
  residentes vigentes ven las de su UF (`infractions.view_own_lot`); quien trabaja en la UF, no.
- El descargo lo manda un residente vigente de la UF, una sola vez y antes de que se resuelva.
- Resuelve solo la administración (`infractions.manage`), una vez: multa (con monto en pesos),
  apercibimiento o anulada, siempre con motivo. Actas, descargos y resoluciones son de solo
  agregado; el estado sale de si hay resolución y descargo. Se audita en el área "Infracciones".
  Migración 025.

## Reglas de las encuestas y votaciones

- Publican la administración y su personal (`polls.manage`): pregunta, detalle opcional, de 2 a
  10 opciones sin repetir y un cierre entre ahora y 90 días (con el reloj de la base). Una
  votación no se edita ni se borra; se puede cerrar antes, una vez (`poll_closures`).
- Votan los residentes vigentes (`polls.vote`). En una encuesta (`per_person`), cada persona una
  vez. En una votación (`per_unit`), una vez por UF, elegida por un residente vigente de esa UF:
  si la UF está alquilada vota el inquilino, no el propietario. El voto no se cambia.
- El voto es secreto: quién votó (`poll_participations`) y qué se votó (`poll_ballots`, sin
  votante ni hora) se guardan aparte. La auditoría dice que alguien votó, nunca qué.
- La administración ve el conteo en vivo. Los vecinos ven el resultado recién al cerrar, y las
  votaciones cerradas hasta 60 días después. La guardia no ve votaciones. Área de auditoría
  "Encuestas y votaciones". Migración 026.

## Reglas de las expensas

- Liquidan, registran pagos y anulan la administración y su personal (`fees.manage`). Los
  residentes vigentes ven la cuenta de su UF (`fees.view_own_lot`); la guardia, nada.
- Un mes se liquida una sola vez (`fee_periods`), con el monto de cada UF y el vencimiento. Cada
  monto es un movimiento `fee` en `ledger_entries`.
- La cuenta es de solo agregado: lo que se debe suma (`fee`, `fine`) y lo pagado resta
  (`payment`). Un error se anula con motivo, una vez, con un movimiento `reversal` de signo
  contrario que apunta al original; una anulación no se anula. El saldo es la suma.
- Una multa resuelta (`infractions/:id/decision` con `fined`) suma un movimiento `fine` a la
  cuenta de su UF en la misma transacción, con vencimiento a los 10 días.
- La fecha de un pago no puede ser futura. La planilla de saldos (CSV) se audita. Área de
  auditoría "Expensas". Migración 027.

## Reglas del cobro en línea

- Cada barrio cobra con su propia cuenta de Mercado Pago (Checkout Pro). La administración del
  barrio (`community.configure`) carga el access token y la clave secreta de los avisos; se
  guardan cifrados con AES-256-GCM (clave derivada de `JWT_SECRET`, atada al barrio) y no se
  vuelven a mostrar. Cambiar `JWT_SECRET` obliga a cargarlas de nuevo.
- Mercado Pago avisa cada pago a `public/payments/mercadopago/<barrio>`, que necesita la dirección
  pública de la API (`PUBLIC_API_URL`, https). Sin ella no se puede elegir Mercado Pago.
- El aviso vale solo con la firma `x-signature` hecha con la clave del barrio. El aviso no dice si
  el pago se aprobó: la API pregunta el pago a Mercado Pago con el token del barrio y anota en la
  cuenta solo un pago aprobado, en pesos, cuya referencia es un pago empezado en ese barrio y por
  el monto exacto. Cada pago de Mercado Pago entra una sola vez; si el vecino paga dos veces el
  mismo enlace, entran los dos y le queda saldo a favor.
- Paga un residente vigente de la UF (`fees.view_own_lot`), siempre el saldo completo. El pago
  queda en la cuenta como `payment` con medio `mercadopago`, a nombre de quien pagó.
- Cobro simulado: con `PAYMENTS_SIMULATOR=1` (la PC de pruebas) el barrio puede elegir pagos
  simulados. El vecino aprueba el pago en una pantalla del panel que hace de Mercado Pago, sin
  mover plata. Áreas de auditoría: "Expensas". Migración 028.

## Reglas de la facturación de SurPass

- Es de la plataforma (`platform.manage`, solo el super admin): tablas `billing_*` sin barrio en
  contexto y sin aislamiento por barrio, porque son datos de Sistemas Informáticos del Sur.
- Tres planes con precio por UF al mes y puesta en marcha, que fija la plataforma (empiezan en 0).
  El abono de un barrio dice el plan, desde cuándo y a quién se le factura (al barrio o a su
  organización); se da de baja con el último día.
- Facturar un mes crea una factura por barrio con abono en ese mes que no tenga una vigente: UF
  activas (con alguien vigente en el padrón) por el precio del plan, más la puesta en marcha si es
  su primera factura vigente. Se puede repetir sin duplicar; se factura hasta el mes siguiente.
- La factura guarda el precio con que se hizo. No se edita: se paga (una vez, sin fecha futura) o
  se anula con motivo (una vez, nunca pagada), y el mes se vuelve a facturar. La planilla se
  audita. Las facturas fiscales (ARCA) se hacen aparte con estos montos. Migración 029.

## Glosario del código

| En el código | En el producto |
| --- | --- |
| `organization` | Administradora o empresa de seguridad con varios barrios |
| `community` | Barrio, country o club |
| `gate` | Acceso o portería |
| `guard_post` | Puesto de guardia |
| `lot` | UF o unidad funcional |
| `person` | Persona del padrón (puede no tener usuario) |
| `lot_link` | Vínculo de una persona con una UF |
| `member` | Usuario con un rol en el barrio |
| `role_assignment` | Rol de un usuario en un ámbito |
| `shift` | Turno de un guardia en un puesto |
| `movement` | Ingreso o egreso registrado en un puesto |
| `consultation` | Respuesta de la UF por una visita sin aviso: quién respondió, qué dijo y por dónde (teléfono o portal) |
| `consultation_request` | Consulta que la guardia le manda a la UF por el portal y espera respuesta |
| `origin_id` | Primer registro de una cadena de correcciones |
| `authorization` | Invitación (un día o varios) o autorización permanente de una UF para una persona |
| `logbook_entry` | Novedad del libro: la escribe un guardia en su turno, o es la nota de traspaso al cerrarlo |
| `handover` | Traspaso de turno: lo que deja un turno y la constancia de que el siguiente lo leyó |
| `announcement` | Comunicado de la administración a los residentes |
| `access rules` | Reglas de acceso del barrio: tiempos y máximos que la administración puede ajustar |
| `login_attempt` | Intento de ingreso que todavía no terminó bien; con cinco se frena el correo |
| `revoked_session` | Sesión cerrada con "Salir", cuyo token ya no sirve |
| `block_list_entry` | Bloqueo: persona o vehículo que no puede entrar al barrio |
| `block_list_lift` | Levantamiento de un bloqueo, con su motivo |
| `emergency` | Emergencia avisada por un residente desde el portal |
| `emergency_acknowledgement` | Un guardia de turno tomó la emergencia y va en camino |
| `emergency_closure` | Cierre de una emergencia: atendida, falsa alarma o cancelada por quien avisó |
| `work` | Obra de una UF, con empresa, plazo, días y horario de trabajo |
| `work_worker` | Persona del personal de una obra, con su documento y el vencimiento del seguro |
| `event` | Evento de una UF que arma un residente, con día, horario y lista de invitados |
| `event_guest` | Invitado de la lista de un evento; entra sin consulta mientras el evento está abierto |
| `credential` | Lo que el invitado muestra para entrar con su autorización: hoy, el código QR |
| `offline package` | Datos que el puesto guarda en la computadora para trabajar sin conexión |
| `device` | Equipo del acceso: cámara de patentes, terminal facial o lector de TAG de un puesto |
| `device_read` | Lo que leyó un equipo y qué decidió SurPass con eso |
| `device_command` | Orden de abrir que espera el agente del barrio para mandarla al equipo |
| `vehicle_tag` | TAG pegado en un vehículo del padrón |
| `parcel` | Paquete que llegó para una UF y quedó en la guardia |
| `parcel_handoff` | Salida de un paquete de la guardia: retirado, devuelto o anulado |
| `amenity` | Espacio común que se reserva: SUM, cancha, parrilla |
| `amenity_booking` | Reserva de un espacio común para una UF, con su horario |
| `request` | Pedido o reclamo de una UF a la administración |
| `request_update` | Mensaje de un pedido, que puede cambiar su estado |
| `checkpoint` | Punto de control de las rondas, con su código impreso |
| `patrol_route` | Recorrido: puntos de control en orden y minutos para hacerlo |
| `patrol` | Ronda: una persona de la guardia haciendo un recorrido |
| `patrol_scan` | Marca de un punto de control durante una ronda |
| `infraction` | Acta de infracción al reglamento contra una UF |
| `infraction_appeal` | Descargo de la UF sobre un acta |
| `infraction_decision` | Resolución de un acta: multa, apercibimiento o anulada |
| `poll` | Encuesta (vota cada residente) o votación (una vez por UF) |
| `poll_participation` | Constancia de que una persona o una UF ya votó, sin qué votó |
| `poll_ballot` | Boleta: la opción elegida, sin votante |
| `fee_period` | Mes liquidado de expensas, con su vencimiento |
| `ledger_entry` | Movimiento de la cuenta de una UF: expensa, multa, pago o anulación |
| `billing_plan` | Plan de SurPass con su precio por UF y su puesta en marcha |
| `billing_subscription` | Abono de un barrio: plan, desde cuándo y a quién se le factura |
| `billing_invoice` | Factura de SurPass a un barrio por un mes |
| `payment_intent` | Pago en línea que empezó un vecino: UF, monto y con qué cobra el barrio |
| `online_payment_settings` | Cómo cobra en línea un barrio, con sus credenciales cifradas |
| `duty_slot` | Turno del cuadrante de la guardia: quién, dónde y de qué hora a qué hora |
| `offline_client_id` | Identificador que el puesto le pone a lo que anota sin conexión, para no subirlo dos veces |

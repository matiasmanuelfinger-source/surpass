# SurPass en una PC propia

Con esta carpeta SurPass corre completo en una sola PC: la base de datos, la API y el panel web.
Sirve para probar cada entrega sin pagar un servidor.

Es una instalación de prueba. El panel se sirve sin cifrado (HTTP), así que se usa solo dentro de
una red de confianza, como la de tu casa. No hay que abrirla a internet tal como está.

## Qué hace falta

- Una PC con Windows 10 u 11 de 64 bits, 8 GB de memoria y unos 5 GB libres en el disco.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), que es gratuito para este uso.
  Se instala con las opciones que propone y pide reiniciar la PC.

## La primera vez

1. Instalá Docker Desktop, reiniciá y abrilo. Esperá a que abajo a la izquierda diga "Engine running".
2. Descargá SurPass desde GitHub: en la página del repositorio, botón verde **Code**, opción
   **Download ZIP**. Descomprimilo en una carpeta fácil de encontrar, por ejemplo `C:\SurPass`.
3. Abrí la carpeta `local` y hacé doble clic en **iniciar.bat**. La primera vez descarga y prepara
   todo, y puede tardar entre 5 y 15 minutos. Cuando termina muestra
   `SurPass esta andando. Abrilo en el navegador: http://localhost:8080`.
4. Hacé doble clic en **crear-administrador.bat**. Te pide tu correo, tu nombre y una contraseña
   de 12 caracteres o más. La contraseña no se ve mientras la escribís.
5. Abrí <http://localhost:8080> en el navegador e ingresá con ese correo y esa contraseña.
6. La primera vez te pide activar el doble factor: instalá en tu teléfono Google Authenticator (o
   Microsoft Authenticator), tocá **+**, **Escanear un código QR** y apuntá a la pantalla. Escribí
   el código de 6 números que muestra la app y guardá los 10 códigos de recuperación en un lugar
   seguro. Desde ahí, cada vez que entres te pide la contraseña y el código de la app.

## El uso de todos los días

- **Encender:** abrí Docker Desktop y, si SurPass no arrancó solo, doble clic en `iniciar.bat`.
- **Apagar:** doble clic en `detener.bat`. Los datos quedan guardados.
- **Entrar desde otra PC o un teléfono de la misma red:** `http://NOMBRE-O-IP-DE-LA-PC:8080`.
  La IP se ve con `ipconfig` en la PC donde corre SurPass. La primera vez, Windows puede preguntar
  si permite el acceso por la red: hay que aceptarlo para redes privadas.

## Probar el puesto de guardia (entrega 3)

1. Entrá como administrador. En **Accesos y puestos** cargá un acceso y al menos un puesto.
2. En **Usuarios** dá de alta a un guardia y generale el enlace de activación. Abrí ese enlace en
   otra computadora o en una ventana de incógnito y fijale la contraseña.
3. Con la cuenta del guardia, tomá el puesto y probá: buscar a un vecino del padrón, pasar un DNI
   por el lector, cargar una visita sin aviso, registrar la salida desde **Adentro ahora**.
4. Para ver dos puestos a la vez, abrí el panel en dos computadoras con dos guardias distintos:
   lo que registra uno aparece en el otro en un par de segundos.
5. Tablero: tocá **Proveedor**, cargá el nombre, elegí **En vehículo** y anotá patente y marca.
   Elegí la UF y tocá **El vecino avisó por teléfono: cargar invitación**: marcá quién avisó y
   la ficha pasa a "Autorizado". Registrá el ingreso y fijate que en **Adentro ahora** cuenta
   "En vehículo".
6. En **Esperados hoy** tocá **Cargar el aviso de un vecino**: buscá al vecino por nombre, UF o
   teléfono y cargá a quien viene, aunque todavía no llegó. Cuando llegue, entra con **Registrar ingreso** desde esa lista.
7. Toque de queda: con la administración, en **Reglas de acceso**, escribí una hora en
   **Proveedores y personal de obra** (por ejemplo, la hora de ahora más cinco minutos) y guardá. En
   el **Padrón**, a un empleado de una UF tocale **Corregir datos** y ponele un **Toque de queda
   propio**. Con el guardia, al registrar su ingreso la ficha dice la hora. Cuando la hora pasa,
   en **Adentro ahora** aparece en rojo, arriba, y el contador **Toque de queda** se pone rojo.

**El lector de DNI** tiene que estar configurado como teclado (así vienen casi todos). Si al pasar
un DNI el sistema no lo reconoce, avisanos qué modelo es.

**La cámara** funciona en la PC donde corre SurPass (`http://localhost:8080`). Desde otra
computadora de la red el navegador no deja usar la cámara sin HTTPS, así que el botón cambia a
**Elegir foto** y se usa una imagen guardada. En un teléfono ese botón abre la cámara igual.

## Probar las invitaciones y el portal del propietario (entrega 4)

1. Entrá como administrador, abrí el **Padrón** y entrá a una UF que tenga un propietario.
   En su fila tocá **Dar acceso al portal**, cargá su correo y copiá el enlace de activación.
2. Abrí ese enlace en un teléfono conectado al mismo wifi (o en una ventana de incógnito), fijá
   la contraseña e ingresá. Vas a caer en **Invitaciones**. Si el propietario tiene teléfono
   cargado, **Enviar por WhatsApp** abre tu WhatsApp con el mensaje y el enlace listos para él.
3. Creá una invitación de **Un día** con el nombre de tu invitado. Tocá **Enviar por WhatsApp**
   o copiá el enlace y abrilo en otro teléfono del mismo wifi: es lo que ve el invitado.
4. Como invitado, completá el documento. Aparece el código QR.
5. Con la cuenta del guardia y el puesto tomado, leé el QR de la pantalla del teléfono con el
   lector, o buscá al invitado por nombre. La ficha sale autorizada, sin llamar a la UF.
   Registrá el ingreso: en el portal del propietario aparece que ya entró.
6. Probá también: leer el mismo QR otra vez (ya no sirve), anular una invitación desde el portal,
   crear una **Permanente** para personal de la casa y mirar **Movimientos de mi UF**.

**El lector** tiene que poder leer códigos QR y estar configurado como teclado. Los lectores 2D
que se usan para el DNI suelen leerlos; si el tuyo no, avisanos qué modelo es. Mientras tanto,
buscá al invitado por su nombre: funciona igual.

**El enlace del invitado** lleva la dirección con la que abriste el panel. Si lo creás desde
`http://localhost:8080` solo abre en esa misma PC: para probar con teléfonos, entrá al panel por
`http://IP-DE-LA-PC:8080` antes de invitar. Fuera de tu red no abre; para eso hace falta la nube.

## Probar la consulta a la UF por el portal (entrega 5, primera parte)

Hace falta una UF con un residente que ya tenga su portal (el paso 1 y 2 de la entrega 4) y un
guardia con el puesto tomado.

1. En un teléfono del mismo wifi, entrá al portal con la cuenta del residente y dejalo abierto en
   cualquier pantalla.
2. Con la cuenta del guardia, buscá un nombre que no esté en el padrón y tocá **Cargar visita sin
   aviso**. Completá nombre, UF, observaciones y, si querés, la foto.
3. Tocá **Consultar a la UF por el portal**. Empieza la cuenta regresiva.
4. En el teléfono aparece el aviso en un par de segundos, con el nombre, la foto y el motivo.
   Tocá **Aprobar el ingreso**.
5. En el puesto la ficha pasa a **Aprobado** y queda el botón **Registrar ingreso**, sin llamar.
6. Probá también: **Rechazar** desde el portal, dejar pasar la cuenta regresiva (aparecen los
   teléfonos de la UF), **Retirar la consulta** y volver a la búsqueda mientras esperás (la
   consulta queda a la derecha, en **Consultas a la UF**, con el botón **Retomar**).
7. Si el residente tiene teléfono cargado, mientras esperás aparece **Avisarle a ... por
   WhatsApp**: abre el WhatsApp de la computadora o del celular del puesto con el aviso y el
   enlace para entrar a aprobar. El mensaje sale del número del puesto y la respuesta por
   WhatsApp no llega a SurPass: el residente aprueba o rechaza desde el portal.

**El aviso llega solo con el portal abierto.** Con el teléfono bloqueado o el portal cerrado no
suena nada: eso llega con la app, en la segunda parte de esta entrega. Mientras tanto, pasada la
cuenta regresiva el guardia llama por teléfono.

**La espera antes de llamar** es de 60 segundos. Desde la entrega 6 la cambia la administración
en **Reglas de acceso**.

## Probar el libro de novedades, los comunicados y los reportes (entrega 6)

**Libro de novedades y traspaso de turno.** Hacen falta dos guardias.

1. Con el primer guardia tomá un puesto y entrá a **Libro de novedades**. Escribí una novedad,
   elegí el tipo (por ejemplo **Incidente**) y sumale una foto.
2. Volvé al puesto y tocá **Cerrar turno**. Escribí la nota para quien sigue y confirmá.
3. Entrá con el segundo guardia y tomá el mismo puesto. Antes de empezar aparece **Traspaso de
   turno** con la nota y las novedades del turno anterior. Tocá **Recibí el turno y leí las
   novedades**.
4. Con la cuenta de la administración, entrá a **Libro de novedades**: se ve el libro de todos los
   puestos, con filtros, y quién recibió cada nota.

**Comunicados.** Hace falta un residente con su portal.

1. Con la administración, entrá a **Comunicados**, escribí uno y publicalo. Probá también
   programar otro para más tarde.
2. Con la cuenta del residente aparece el aviso de que tiene un comunicado sin leer. Al
   abrirlo queda como leído.
3. De vuelta en la administración, tocá **Ver quién lo leyó** para ver quién sí y quién falta.
   Probá **Retirar**: el residente deja de verlo.

**Reportes, auditoría y reglas de acceso.** Con la cuenta de la administración.

1. **Reportes:** buscá los movimientos por fechas, UF, persona, patente o guardia y tocá
   **Descargar planilla**. El archivo se abre con Excel. Arriba están las otras pestañas:
   **Rechazos** (a quién rechazó la UF y a quién frenó la lista de bloqueo), **Permanencias
   excedidas** (deliverys y servicios que se quedaron más que el máximo de las reglas de acceso)
   y **Totales** (ingresos, egresos y rechazos de cada día, de cada puesto y de cada tipo). Cada
   una tiene su planilla.
2. **Auditoría:** se ve quién hizo cada cosa y cuándo, incluida la descarga que acabás de hacer,
   con sus datos en castellano (el reporte, las fechas, la UF, cuántas filas). Probá filtrar por
   área y por persona.
3. **Reglas de acceso:** cambiá, por ejemplo, la espera antes de llamar por teléfono y guardá.
   Rige desde ese momento.

**Auditoría de la plataforma.** Con la cuenta de super admin, tocá **Auditoría** en el menú: se
ve lo que se hizo fuera de los barrios, como una empresa nueva, un precio cambiado en
**Facturación**, una cuenta activada o un doble factor puesto. Lo de cada barrio sigue en la
auditoría del barrio.

**Seguridad del ingreso.** Con cinco contraseñas mal seguidas, ese correo no puede ingresar
durante 15 minutos, aunque después escriba la correcta. Y **Salir** ahora cierra la sesión del
todo. Al actualizar a esta entrega, todos tienen que ingresar de nuevo una vez.

## Cargar el padrón desde Excel

En **Padrón**, tocá **Importar planilla** y elegí el archivo .xlsx tal como lo guarda Excel (se
lee la primera hoja) o un CSV. Descargá la planilla modelo para ver las columnas. Antes de cargar
nada muestra el resumen; si hay errores, dice la fila y qué corregir. Un .xls viejo hay que
guardarlo primero como «Libro de Excel (.xlsx)».

## Probar las correcciones del padrón, los accesos y los puestos

Con la cuenta de la administración.

1. En **Padrón**, abrí una UF. En la fila de una persona tocá **Corregir datos**: cambiá el
   nombre, el documento o el teléfono y guardá. Si es inquilino, ahí mismo se cambia el fin del
   alquiler.
2. Cargá una persona de prueba, tocá **Corregir datos** y después **Borrar del padrón**. Sirve
   para lo que se cargó por error. A quien ya tiene movimientos o cuenta del portal el sistema no
   lo borra y te dice qué hacer.
3. En **Vehículos** y **Mascotas**, probá **Corregir** y **Quitar**.
4. En **Accesos y puestos**, probá **Cambiar nombre** y **Dar de baja** en un puesto. Entrá con un
   guardia: ese puesto ya no aparece para tomar. Volvé y tocá **Reactivar**.
5. En una UF, arriba, cambiá el **Número de UF** o la **Manzana** y guardá. Abajo de todo está
   **Dar de baja la UF**: con una UF de prueba sin gente, escribí el motivo y confirmá. Queda
   marcada al final del padrón, no se le puede cargar nada y el puesto ya no la ofrece. Si la UF
   tiene gente vigente, saldo de expensas u obra en curso, el sistema te dice qué falta. Tocá
   **Reactivar la UF** para volver atrás.

## Probar la recuperación de contraseña

1. Con un guardia, equivocate la contraseña cinco veces: el ingreso queda frenado.
2. Con la administración, en **Usuarios**, tocá **Generar enlace para cambiar la contraseña** en la
   fila del guardia y copiá el enlace. Para un vecino con portal está en la ficha de su UF.
3. Abrí el enlace, elegí una contraseña nueva y entrá con ella. Si el guardia tenía la sesión
   abierta en otra computadora, ahí le pide ingresar de nuevo.

## Probar el cierre de sesiones

1. Entrá con un guardia en dos navegadores (o en la computadora y en el teléfono).
2. Con la administración, en **Usuarios**, tocá **Cerrar sus sesiones** en la fila del guardia y
   confirmá. En los dos navegadores del guardia, al tocar cualquier cosa le pide ingresar de nuevo,
   con la misma contraseña.
3. Con cualquier cuenta, abajo a la izquierda tocá **Mi cuenta** y después **Cerrar la sesión en
   todos los dispositivos**: se cierra ahí y en cualquier otro lugar donde la tuvieras abierta.
4. Con un guardia, tomá un puesto y cerrá el turno: después del resumen, **Ir a ingresar**. La
   computadora del puesto queda lista para que el que sigue entre con su cuenta.

## Probar el doble factor

1. Ingresá con un administrador del barrio que todavía no lo activó: lo manda a **Activá el doble
   factor**. Escaneá el QR con Google Authenticator, escribí el código y guardá los códigos de
   recuperación (**Copiar los códigos**).
2. Salí y volvé a entrar: después de la contraseña pide el **Código de la app**. Probá también con
   uno de los códigos de recuperación: sirve una sola vez.
3. Un guardia o un vecino entran como siempre, solo con la contraseña.
4. Con otro administrador, en **Usuarios**, tocá **Quitar el doble factor** en la fila del primero:
   se cierran sus sesiones y al entrar le pide activarlo de nuevo.
5. Si el super admin pierde el teléfono y los códigos de recuperación: en la PC donde corre
   SurPass, doble clic en **quitar-doble-factor.bat** y escribí su correo.

## Probar el grupo familiar de la UF

1. Entrá al portal con un propietario y abrí **Mi grupo familiar**. Sumá a alguien de tu familia
   con su teléfono y a alguien del personal de la casa.
2. En la fila del familiar tocá **Darle acceso al portal**, cargá su correo y mandale el enlace con
   **Enviar por WhatsApp**. Abrilo en otro teléfono, elegí la contraseña y entrá: ve la misma UF.
3. Con la administración, abrí la ficha de esa UF en el **Padrón**: cada uno dice **Grupo de** y
   el nombre del titular.
4. Para probar un alquiler: en la ficha de otra UF, sumá un inquilino con fecha de fin y dale
   acceso al portal. Mientras dure el contrato, el propietario no figura (la ficha lo dice) y el
   grupo lo arma el inquilino desde su portal. Si le ponés al contrato una fecha de fin pasada,
   el grupo del inquilino deja de figurar y el propietario vuelve solo.

## Probar la lista de bloqueo

1. Entrá con la administración o con el jefe de seguridad y abrí **Bloqueos**. Bloqueá a una
   persona con su documento y el motivo, y a un auto con su patente.
2. En otra computadora o ventana, entrá con un guardia, tomá un puesto y buscá ese documento o esa
   patente: aparece arriba de todo en rojo, con el motivo. Si igual intentás registrarle el
   ingreso como visita, SurPass no lo deja.
3. Volvé a **Bloqueos**, tocá **Levantar el bloqueo** y escribí por qué. Pasa a **Levantados y
   vencidos**, y en el puesto la persona ya no aparece en rojo.

## Probar el botón de emergencias

1. En una computadora, entrá con un guardia y tomá un puesto.
2. En un teléfono o en otra ventana, entrá al portal con un propietario, abrí **Emergencia** y
   tocá, por ejemplo, **Emergencia médica**. Escribí una indicación y tocá **Avisar a la guardia**.
3. En el puesto aparece arriba de todo un cartel rojo, con un pitido, el nombre y el teléfono de
   quien avisó. Tocá **Voy en camino**: en el portal se ve quién va.
4. Tocá **Terminó: cerrar la emergencia**, elegí **Atendida**, contá qué pasó y cerrala. El cartel
   desaparece del puesto y el vecino lo ve en **Avisos anteriores**.
5. Probá también avisar y tocar **Fue sin querer: cancelar el aviso**.
6. Con la administración o el jefe de seguridad, abrí **Emergencias** para ver el historial.

## Probar obras y contratistas

1. Entrá con la administración y abrí **Obras**. Cargá una obra para una UF con plazo, días y
   horario, y sumá a una persona con su documento y la fecha hasta la que tiene seguro.
2. En otra computadora o ventana, entrá con un guardia, tomá un puesto y buscá a esa persona por
   nombre o documento. Si es día y hora de obra, aparece en verde: tocá **Registrar ingreso** y
   queda adentro como proveedor de esa UF.
3. Para ver un rechazo, cargá otra obra sin el día de hoy, o sumá a alguien y después cambiá el
   horario. En el puesto aparece en dorado con el motivo y sin botón para dejarlo entrar.
4. Volvé a **Obras**: renová un seguro, quitá a alguien y tocá **Dar por terminada** con el
   motivo. La obra pasa a **Vencidas y terminadas** y su personal ya no aparece en el puesto.
5. Entrá con un residente de esa UF (con su portal activado) y abrí **Obras de mi UF**: ve la
   obra, el personal y si cada uno puede entrar hoy. Las obras de otras UF no las ve.
6. Seguros y ART: en **Obras**, al lado del seguro de cada persona tocá **Cargar PDF o foto**.
   Elegí el PDF de la póliza (desde el teléfono podés sacarle una foto), escribí la aseguradora,
   el número de póliza y hasta cuándo vale, y tocá **Guardar seguro**. Cargá también uno vencido:
   quedan los dos, cada uno con **Vigente** o **Vencido** y su botón **Ver PDF** o **Ver foto**.
   A un empleado o proveedor del **Padrón** se le cargan igual desde **Corregir datos**, y en el
   puesto su ficha dice si el seguro está al día o vencido.

## Probar los eventos con lista de invitados

1. En un teléfono o en otra ventana, entrá al portal con un propietario y abrí **Eventos**. Poné
   qué se festeja, el día de hoy y un horario que ya haya empezado. En **Invitados** escribí una
   persona por renglón, por ejemplo `Ana Gómez 30.111.222` y `Beto Pérez`. Tocá **Armar el
   evento**. Probá **Avisar a los invitados por WhatsApp**: abre tu WhatsApp con el mensaje listo.
2. En la computadora del puesto, con un guardia y un puesto tomado, aparece **Eventos de hoy** con
   cuántos llegaron. Buscá a un invitado por nombre o DNI y tocá **Registrar ingreso**. A quien no
   tiene DNI en la lista, anotale el que muestra.
3. En el portal se ve a qué hora llegó cada uno. Sumá y quitá invitados, y al final tocá
   **Cancelar el evento**: el puesto deja de ofrecerlo.
4. Con la administración o el jefe de seguridad abrí **Eventos del barrio**: están los de hoy y los
   próximos 30 días de todas las UF, con quién lo armó, cuántos invitados y **Ver la lista**. Para
   ver otros días, elegí **Desde** y **Hasta** y tocá **Ver**.

## Probar el puesto sin internet

1. En la computadora del puesto, con un guardia y un puesto tomado, esperá unos segundos: el
   puesto baja solo los datos para trabajar sin conexión.
2. Cortá la conexión: si el puesto es otra computadora o un teléfono, apagale el wifi o
   desenchufale el cable de red. Si es la misma PC donde corre SurPass, hacé doble clic en
   `detener.bat` sin cerrar el navegador. Arriba aparece la franja negra **Sin conexión con el
   servidor**. No recargues la página.
3. Buscá a un residente y tocá **Entra a la UF**. Buscá a alguien bloqueado: aparece en rojo y no
   se puede anotar. Buscá un nombre que no figura, tocá **Anotar visita autorizada por teléfono**,
   elegí la UF y quién atendió. Registrá la salida de alguien desde **Adentro ahora**. Todo queda
   en **Para subir**.
4. Volvé a conectar (o doble clic en `iniciar.bat`). En unos segundos
   el puesto dice cuántos registros subió y cuáles quedaron marcados para revisar. En
   **Movimientos** se ven con la hora en que pasaron y la etiqueta **Sin conexión**.

## Probar los equipos del acceso (con el simulador)

1. Como administración, en **Accesos y puestos** tené un acceso con su puesto. En el padrón,
   cargale una patente a un vehículo de una UF.
2. Los equipos los da de alta solo soporte: entrá con la cuenta de la plataforma (la de
   **crear-administrador.bat**), abrí el barrio y andá a **Equipos**. Completá una cámara de
   patentes en ese puesto, con la IP, el puerto, el usuario, la clave y el modelo del aparato, y
   tocá **Dar de alta el equipo**. Aparece la clave del equipo: es para el agente que se instala
   en el barrio. Tocá **Ya la copié** (no se vuelve a mostrar). Con **Corregir la conexión**
   cambiás esos datos sin volver a escribir la clave del aparato.
   Con la administración, **Equipos** muestra los equipos sin los datos de conexión y sin
   botones: solo asigna los TAG.
3. Con soporte, en la tarjeta del equipo escribí la patente y tocá **Simular lectura**. Sin un guardia de turno
   dice **Sin guardia**: la barrera no se abre sola.
4. Con un guardia, tomá el puesto. Volvé a simular la patente: dice **Abrió**, y en el puesto se
   ve en **Equipos del puesto** y en **Últimos movimientos**. Simulá una patente que no figura: el
   puesto la ve como **Decidí vos** con el botón **Buscar**.
5. En el puesto tocá **Abrir** con el nombre del equipo, escribí el motivo y tocá **Abrir la
   barrera**.
6. Para los TAG: en **Equipos**, **Asignar un TAG** con la patente y el número. Dale de alta un
   lector de TAG y simulá ese número.

## Conectar los equipos reales (agente del barrio)

El agente del barrio es el programa que habla con los equipos del acceso. Arranca solo con
SurPass, en esta misma PC, y escucha en el puerto 8090. Hace tres cosas: le pasa a SurPass lo que
leen las cámaras, faciales y lectores; abre las barreras con los relés Shelly cuando SurPass lo
ordena; y mantiene cargadas las caras de cada facial.

**Antes de empezar**

- Esta PC y los equipos tienen que estar en la misma red, con IP fija cada equipo (se configura en
  el equipo o en el router).
- La primera vez que arranca, Windows puede preguntar si deja que Docker reciba conexiones: decí
  que sí en las redes privadas. Sin eso, las cámaras no le pueden avisar al agente.
- Anotá la IP de esta PC: en una ventana de comandos, `ipconfig`, la «Dirección IPv4».

**Para cada equipo**

1. Con soporte, en **Equipos**, dalo de alta con su IP, puerto, usuario, clave, modelo y número
   de serie. Aparece la clave del equipo: copiala.
2. Doble clic en `agregar-equipo.bat` (en la carpeta `local`), pegá la clave y apretá Enter. El
   agente la toma solo en unos segundos. Al final la ventana muestra las direcciones para las
   cámaras Hikvision.
3. En **Equipos**, la tarjeta del equipo pasa a decir **Conectado con el agente del barrio**. Si
   dice **Sin conexión**, el agente no está andando o no tiene esa clave.
4. Configurá el equipo según la marca:
   - **Relé Shelly (Pro 1, Pro 2 o Pro 3):** desde su página (entrá con la IP en el navegador),
     poné una clave en Settings › Authentication y cargala en **Equipos** (el usuario es siempre
     `admin`). Cada canal se cablea en seco a la entrada de pulsador de su barrera: el agente le
     da un pulso de 1 segundo. En la cámara, facial o lector, elegí en **Equipos** qué canal abre
     su barrera.
   - **Hikvision (cámara de patentes o facial):** en el equipo, en Configuración › Red ›
     Avanzado › HTTP Listening (en los faciales, «Alarm host» o «HTTP host»), cargá la dirección
     que mostró `agregar-equipo` para ese equipo. Lleva una parte secreta: no la compartas.
   - **Dahua:** no hay que configurar nada en el equipo. El agente se conecta solo con la IP, el
     usuario y la clave cargados en **Equipos**.
   - **ZKTeco:** en el equipo, en Comunicación › Servidor en la nube (ADMS), poné la IP de esta PC
     y el puerto 8090, sin HTTPS. El agente lo reconoce por el número de serie: tiene que ser el
     mismo que cargaste en **Equipos** (está en el menú Info del sistema del equipo).
5. Probalo: pasá con una patente cargada en el padrón, o la cara o el TAG de un vecino, con un
   guardia de turno. En el puesto se ve la lectura y la barrera se abre.

**Importante en los faciales y cámaras:** si la barrera se abre con un Shelly, no cablees el relé
propio del equipo a la barrera. Así la decide SurPass (con sus reglas, bloqueos y horarios) y no el
equipo solo.

**La red de los equipos:** los ZKTeco se reconocen solo por su número de serie (su protocolo no
trae clave), así que alguien conectado a esa red que lo sepa podría mandar marcas falsas. Conviene
que las cámaras, faciales, lectores, relés y esta PC estén en una red aparte de la de los vecinos y
el wifi de invitados (una VLAN del router), y no abrir el puerto 8090 hacia internet.

**Para ver qué está haciendo el agente:** en Docker Desktop, sección **Containers**, abrí
`surpass-agente-1` y mirá **Logs**: dice cada lectura, qué decidió SurPass y cada barrera que
abrió. También responde en `http://localhost:8090/salud`, con el estado de cada equipo.

**Lo que hay que probar con cada modelo:** el agente está probado con equipos simulados que
hablan como dicen los manuales de cada marca. Cada modelo tiene sus diferencias de firmware, así
que la primera vez con un modelo nuevo hay que probar las tres cosas: que la lectura llegue, que la
barrera abra y, en los faciales, que la cara quede cargada. En los ZKTeco, la carga de caras
depende del modelo (los que reconocen con foto común, «visible light»).

## Probar las fotos para los faciales

1. Con soporte, dale de alta un **Terminal facial** en un puesto (como en la sección de arriba).
2. Con la administración, en el padrón abrí una UF y tocá **Corregir datos** en una persona que
   tenga documento. En **Foto para los faciales** tocá **Cargar la foto** y elegí una foto de
   frente (en el teléfono se abre la cámara). Se ve la foto y dice **Cargada en 0 de 1 facial**.
3. Con soporte, en **Equipos** la tarjeta del facial dice **1 por cargar**. Tocá **Ver quiénes
   están** y después **Simular la carga de fotos** (hace lo que va a hacer el agente del barrio):
   la persona pasa a **Cargada (simulado)**.
4. Con la administración, volvé a la persona: dice **Cargada en 1 de 1 facial**. Tocá **Quitar la
   foto** y confirmá: la foto se borra y el facial la muestra **Por quitar** hasta la próxima carga.
5. Con el usuario de un vecino que figura en el padrón con su DNI, entrá al portal: arriba aparece
   **Cargá tu foto para entrar con el facial**. Tocá **Cargar mi foto** y probá primero con una
   foto oscura o movida: dice por qué no sirve. Con una buena, queda guardada y ya no la puede
   cambiar él (se lo pide a la administración).

## Probar los sectores (gimnasio, sauna, SUM)

1. Con la administración, entrá a **Sectores**. Escribí **Gimnasio**, marcá quiénes entran y qué
   días; si no abre todo el día, poné a qué hora abre y cierra (por ejemplo 07:00 y 22:00). Tocá
   **Armar el sector**.
2. Con soporte, en **Equipos** dá de alta un **Terminal facial** y en **Puesto o sector** elegí
   **Sector: Gimnasio**. En el simulador del equipo escribí el DNI de un vecino: dice **Abrió** y
   **Entró a Gimnasio**. Con el DNI de un empleado del padrón dice que el gimnasio no es para
   empleados.
3. Con la administración o el jefe de seguridad, en **Sectores** tocá **Bloquear en Gimnasio**,
   elegí la UF y después a una persona o **Toda la UF**, escribí el motivo y tocá **Bloquear la
   entrada a Gimnasio**. Probá de nuevo en el simulador: no abre y dice el motivo.
4. Tocá **Levantar el bloqueo**, escribí por qué y confirmá: el facial vuelve a abrir. En
   **Últimas lecturas** del sector queda cada intento.
5. Probá **Corregir**, **Dar de baja** y **Reactivar** un sector.

Ojo: el simulador cuenta como repetida la misma lectura de la misma persona dentro del minuto en
que se le abrió. Para probar seguido, usá personas distintas o esperá un minuto.

## Probar los ajustes del barrio

1. Con la administración, entrá a **Ajustes del barrio**. Cambiá el nombre o el tipo, escribí la
   dirección y el teléfono de la guardia y tocá **Guardar los datos**. El nombre cambia en el menú.
2. Con un vecino, creá una invitación y abrí su enlace: abajo de los datos aparecen **Dónde queda**
   (abre el mapa) y **Guardia** (llama desde el teléfono).
3. Desde **Ajustes del barrio** entrá a **Reglas de acceso**: ahora también se ajustan el **Tiempo
   para responder la consulta**, la **Validez de una aprobación** y la **Entrada a un evento antes
   de que empiece**. Probá poner 15 minutos en esta última: el puesto deja entrar a un invitado de
   la lista recién 15 minutos antes del evento, y si llega antes le dice desde qué hora puede.

## Probar la marca del barrio

1. Con la administración, entrá a **Ajustes del barrio** y de ahí a **Marca del barrio**. Tocá **Cargar el logo** y elegí un PNG o
   JPG (mejor con fondo transparente): aparece arriba del nombre del barrio, en el menú.
2. Elegí el **Color principal** (oscuro) y el **Color de acento**. La muestra de abajo enseña cómo
   queda el menú. Probá un color claro: no te deja guardarlo, porque el texto no se leería.
3. Escribí una **Dirección de la pantalla de ingreso** (por ejemplo `los-robles`) y tocá
   **Guardar la marca**. El menú cambia de color.
4. Desde otra ventana sin sesión (o de incógnito), abrí `http://localhost:8080/ingresar/los-robles`:
   se ve el nombre, el logo y los colores del barrio. Ingresá desde ahí con cualquier usuario del
   barrio.
5. Para volver atrás: **Quitar el logo** y **Volver a los colores de SurPass**.

## Probar la paquetería

1. Con un guardia, tomá un puesto y entrá a **Paquetes**. En **Recibir un paquete** elegí la UF,
   escribí para quién es y, si querés, la empresa y los bultos. Tocá **Recibir el paquete**.
2. En la tarjeta del paquete tocá **Avisarle a … por WhatsApp**: se abre WhatsApp con el mensaje
   listo (la UF tiene que tener un teléfono cargado en el padrón).
3. Con el usuario del vecino de esa UF, entrá a **Mis paquetes**: el paquete figura en la guardia.
4. De vuelta en el puesto, tocá **Entregar**, escribí quién lo retira y tocá **Entregar el
   paquete**. Para otro paquete probá **Devolver o anular** con un motivo.
5. Con la administración, en **Paquetes** tocá **Ver los últimos 200 paquetes**.

## Probar las reservas de espacios comunes

1. Con la administración, entrá a **Espacios comunes**, escribí el nombre (por ejemplo SUM), el
   horario y los límites, y tocá **Dar de alta el espacio**.
2. Con el usuario de un vecino, entrá a **Reservas**: elegí el espacio y el día y fijate qué está
   libre. Elegí **Desde** y **Hasta** y tocá **Reservar**.
3. Con otro vecino, mirá el mismo día: ese horario figura como reservado, sin decir de quién.
   Probá reservar encima: no te deja.
4. Cancelá una reserva desde **Mis reservas**. Con la administración, cancelá otra con un motivo y
   probá **Cambiar horario y límites**.
5. Con un vecino reservá un horario de hoy. En la computadora del puesto, con un guardia y un
   puesto tomado, aparece **Reservas de hoy** con el espacio, la UF y si está por empezar o en
   uso. Una reserva cancelada deja de aparecer.

## Probar los pedidos y reclamos

1. Con el usuario de un vecino, entrá a **Pedidos y reclamos**, elegí el tipo, escribí el asunto
   y qué pasa, y tocá **Enviar el pedido**. Aparece en **Mis pedidos** como abierto.
2. Con la administración (o con un usuario con el rol Intendencia, que entra directo ahí), entrá
   a **Pedidos y reclamos**: el pedido está en **Pendientes**. Abrilo, escribí una respuesta,
   elegí **En curso** en **Estado** y tocá **Enviar respuesta**.
3. Con el vecino, abrí el pedido: ve la respuesta y puede contestar, pero no cambiar el estado.
4. Con la administración, respondé eligiendo **Resuelto**. El pedido sale de **Pendientes** y
   figura en **Todos**. El vecino ya no puede escribir ahí: si el problema sigue, abre uno nuevo.

## Probar las rondas

1. En **Usuarios**, dale a alguien el rol Rondín (o usá un guardia o el jefe de seguridad).
2. Con la administración o el jefe de seguridad, entrá a **Rondas** y después a **Puntos y
   recorridos**. Da de alta dos o tres puntos (por ejemplo Garita norte y Plaza central) y fijate
   el código de cada uno. Tocá **Imprimir los puntos** para ver la hoja con el QR.
3. En **Armar un recorrido**, escribí el nombre y los minutos, elegí cada punto y tocá **Sumar el
   punto** en el orden en que se recorren. Tocá **Guardar el recorrido**.
4. Con el rondín, entrá a **Mi ronda**, tocá **Empezar la ronda** y escribí el código de un punto
   (o leé el QR con el lector del puesto). Probá un código inventado: no lo acepta.
5. Terminala antes con un motivo, o marcá todos los puntos y mirá que termina sola.
6. Con un supervisor o el jefe, entrá a **Rondas**: figuran las rondas del día, cuántos puntos
   marcó cada una y el motivo de las incompletas.

## Probar el presentismo

1. Con la administración o el jefe de seguridad, entrá a **Presentismo**. En **Cargar un turno**
   elegí a un guardia, su puesto, el día de hoy y un horario que haya empezado hace una hora.
   Cargá otro a un segundo guardia empezando ahora, y uno al rondín **Sin puesto**.
2. Probá cargarle al primer guardia otro turno a la misma hora: no lo deja.
3. Con el segundo guardia, tomá su puesto en **Puesto de guardia**. Con el rondín, entrá a **Mi
   ronda** y tocá **Tomar turno**.
4. Volvé a **Presentismo**: el primero figura **Faltó**, el segundo **En el puesto** y el rondín
   también. Si alguien toma un puesto sin tener turno, figura en **Turnos fuera del cuadrante**.
5. Tocá **Descargar planilla** y abrila con Excel. Después probá **Quitar del cuadrante**.

## Usar el panel en el teléfono

1. Conectá el teléfono al mismo wifi que la PC de pruebas y abrí en el navegador la dirección del
   panel (la misma que usás en las otras computadoras de la casa, con el número de la PC).
2. En Android (Chrome), tocá los tres puntos y **Agregar a la pantalla principal**. En iPhone
   (Safari), tocá **Compartir** y **Agregar a inicio**. Queda el ícono de SurPass.
3. Abrilo desde el ícono e ingresá con un guardia: tomá el puesto, buscá a alguien y cargá una
   visita. Con el rondín, tomá turno y hacé una ronda escribiendo el código del punto.
4. Sin HTTPS el teléfono lo guarda como acceso directo: abre igual, pero no puede usar la cámara
   para la foto ni para leer el QR de los puntos (eso llega con la nube).

## Probar las infracciones

1. Con un guardia, entrá a **Infracciones**, elegí una UF, el tipo y escribí qué pasó. Tocá
   **Labrar el acta**.
2. Con un vecino de esa UF, entrá a **Infracciones** en el portal: figura el acta. Escribí tu
   descargo y tocá **Mandar el descargo**.
3. Con la administración, entrá a **Infracciones**: el acta figura **Con descargo**. Abrila, leé el
   descargo, elegí **Multa**, poné el monto y el motivo, y tocá **Guardar la resolución**.
4. Volvé al portal del vecino: ve la multa con su monto y el motivo.

## Probar las encuestas y votaciones

1. Con la administración, entrá a **Votaciones**, escribí la pregunta, dejá **Votación: un voto por
   UF**, revisá las opciones (podés sumar más) y la fecha de cierre, y tocá **Publicar la votación**.
2. Con dos vecinos de UF distintas, entrá a **Votaciones** en el portal, elegí una opción y tocá
   **Votar**. Mientras está abierta no ven cómo viene; un segundo vecino de la misma UF ya no puede
   votar.
3. Con la administración, mirá el conteo en vivo y tocá **Cerrar ahora** para cerrarla antes.
4. Volvé al portal: la votación figura **Cerrada** con el resultado y la opción que ganó.

## Probar las expensas

1. Con la administración, entrá a **Expensas**. En **Liquidar un mes**, elegí el mes, escribí un
   monto en **Mismo monto para todas**, tocá **Poner en todas**, corregí alguna UF si hace falta y
   tocá **Liquidar el mes**. El saldo de cada UF sube.
2. Tocá una UF para entrar a su cuenta. Registrá un pago con su monto, medio y comprobante.
3. Para probar un error, tocá **Anular** en ese pago, escribí el motivo y confirmá: el saldo vuelve
   a lo de antes y el pago queda tachado.
4. Resolvé una infracción con multa: aparece sola en la cuenta de esa UF.
5. Con un vecino, entrá a **Expensas** en el portal: ve la cuenta de su UF y su saldo.

## Probar el cobro de expensas en línea

En la PC de pruebas el cobro es simulado: Mercado Pago necesita avisarle cada pago a SurPass por
internet, y esta PC no está publicada. El recorrido es el mismo que con Mercado Pago, sin mover plata.

1. Con la administración, entrá a **Expensas**. En **Cobro en línea**, elegí **Pagos simulados,
   para probar sin cuenta** y tocá **Guardar cómo cobra el barrio**.
2. Con un vecino de una UF que deba algo, entrá a **Expensas**: aparece **Pagar … (simulado)**.
3. Tocá el botón: se abre la pantalla que hace de Mercado Pago, con la UF y el monto. Tocá
   **Aprobar el pago**.
4. Volvés a **Expensas** con el aviso de que el pago entró y la UF **Al día**. La administración
   ve el pago en la cuenta de la UF, con medio Mercado Pago.

Cuando SurPass esté en la nube, en **Cobro en línea** se elige **Con la cuenta de Mercado Pago del
barrio** y se pegan las dos claves de la cuenta de Mercado Pago del barrio.

## Probar la facturación de SurPass

1. Entrá con la cuenta de la plataforma (la que creaste con **crear-administrador.bat**). En el menú,
   tocá **Facturación**.
2. En **Planes**, poné el precio por UF y la puesta en marcha de un plan y tocá **Guardar el precio**.
3. En **Abono de cada barrio**, tocá **Dar de alta** en un barrio, elegí el plan y a quién se le
   factura, y guardá.
4. Tocá **Facturar** el mes: aparece la factura con las UF que tienen gente en el padrón y la
   puesta en marcha. Tocá **Registrar pago** para darla por cobrada, o **Anular** con un motivo.
5. **Descargar planilla** baja el mes en una planilla para la factura fiscal.

## Actualizar a una entrega nueva

1. Descargá de nuevo el ZIP desde GitHub.
2. Copiá el archivo `local\.env` de la carpeta vieja a la carpeta `local` de la nueva.
   Ese archivo tiene las claves internas de tu instalación: sin él no se puede abrir la base.
   Copiá también la carpeta `local\agente`, que tiene las claves de los equipos del acceso.
3. Doble clic en `iniciar.bat` de la carpeta nueva. Aplica solo los cambios y conserva los datos.

## Si algo falla

- **"Docker no esta andando":** abrí Docker Desktop y esperá a que diga "Engine running".
- **"SurPass no pudo arrancar":** copiá todo el texto de la ventana y envialo a soporte.
- **El puerto 8080 está ocupado por otro programa:** abrí `local\.env` con el Bloc de notas,
  cambiá `SURPASS_PORT=8080` por otro número (por ejemplo `8081`) y volvé a iniciar.
- **El puerto 8090 (el del agente) está ocupado:** agregá `AGENTE_PORT=8091` a `local\.env` y
  volvé a iniciar. En los ZKTeco y en las direcciones de las cámaras Hikvision va ese puerto.

## Empezar de cero

Para borrar todos los datos de prueba: `detener.bat`, después en Docker Desktop, sección
**Volumes**, borrá `surpass_surpass-data`, borrá también `local\.env` y volvé a iniciar.
Esto elimina el padrón y los usuarios cargados y no se puede deshacer.

## Para quien administra el equipo

- Todo se define en `docker-compose.local.yml`, en la raíz del repositorio.
- Las claves de los equipos que usa el agente van en `local/agente/claves.txt`, una por renglón. Lo
  que recuerda el agente (qué caras cargó en cada facial) va en el volumen `surpass_agente-datos`.
- `iniciar.ps1` genera `local/.env` con claves aleatorias para PostgreSQL y para firmar sesiones.
- La API se conecta a la base con el rol sin privilegios `surpass_api`; las migraciones corren
  aparte, con el dueño del esquema, cada vez que se inicia.
- En Linux o macOS los mismos scripts corren con PowerShell 7: `pwsh local/iniciar.ps1`.

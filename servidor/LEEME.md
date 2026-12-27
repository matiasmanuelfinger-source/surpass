# SurPass en un servidor con HTTPS

Con esta carpeta SurPass corre en un servidor propio, publicado en internet con su dominio y con
HTTPS. Es la instalación para el piloto y para los barrios: la guardia, la administración y los
vecinos entran desde cualquier lado, y la cámara del teléfono y el panel instalado funcionan.

Adentro del servidor corren siete piezas, todas con Docker:

| Pieza | Qué hace |
|---|---|
| Caddy | Atiende HTTPS. Pide y renueva solo el certificado del dominio (Let's Encrypt). |
| Panel | Las pantallas de SurPass. |
| API | Las reglas y los datos. Desde afuera solo se llega a los avisos de Mercado Pago y al agente de los equipos. |
| Base de datos | PostgreSQL. No se publica a internet. |
| Migraciones | Pone la base al día cada vez que arranca una versión nueva, y termina. |
| Copias | Una copia de la base por día, a las 3 de la mañana, en `servidor/copias`. |
| Copias afuera | Sube cada copia, cifrada, fuera del servidor, y avisa si algo falla. |

## Qué hace falta

1. **Un servidor Linux** (Ubuntu 24.04 o Debian 12), con 2 GB de memoria y 25 GB de disco para
   el piloto. Cualquier proveedor sirve: lo único que se necesita es entrar por SSH y que tenga
   una dirección IP pública fija.
2. **Un dominio**, por ejemplo `surpass.com.ar`, o una parte de uno, como `app.surpass.com.ar`.
3. **Un correo** donde Let's Encrypt avise si algo falla con el certificado.

> Sobre dónde están los datos: SurPass guarda datos personales (padrón, documentos, fotos). Si
> el servidor queda fuera de Argentina, la Ley 25.326 pide acordar la transferencia internacional
> de datos. Conviene revisarlo con un abogado antes de cargar un barrio real.

## La primera vez

### 1. Apuntar el dominio al servidor

En el panel donde compraste el dominio (NIC Argentina, o el proveedor de DNS que uses), creá un
registro **A** con el nombre del dominio (o `app`, si vas a usar `app.surpass.com.ar`) y la
dirección IP del servidor. Puede tardar desde unos minutos hasta un par de horas en verse.

Para comprobarlo, desde tu PC: `ping surpass.com.ar` tiene que responder con la IP del servidor.

### 2. Preparar el servidor

Entrá por SSH (en Windows: `ssh root@IP-DEL-SERVIDOR` desde PowerShell) y corré:

```sh
# Docker, con Docker Compose incluido
curl -fsSL https://get.docker.com | sh

# Cortafuegos: solo SSH, HTTP y HTTPS
apt-get install -y ufw git
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443
ufw --force enable

# Memoria de reserva en el disco: armar el panel en una versión nueva pide más de 2 GB
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

Si el proveedor tiene un cortafuegos propio en su panel, abrí también ahí los puertos 22, 80 y 443.

### 3. Bajar SurPass

El repositorio es privado, así que GitHub pide permiso. La forma más simple es un token que solo
deja leer este repositorio:

1. En GitHub: tu foto › **Settings** › **Developer settings** › **Personal access tokens** ›
   **Fine-grained tokens** › **Generate new token**.
2. En **Repository access** elegí **Only select repositories** y marcá `surpass`.
3. En **Permissions › Repository permissions**, **Contents: Read-only**. Generalo y copialo.

En el servidor:

```sh
cd /opt
git clone https://github.com/matiasmanuelfinger-source/surpass.git
# Usuario: tu usuario de GitHub. Contraseña: el token de recién.
cd surpass
# Que recuerde el token, así actualizar no lo vuelve a pedir.
git config credential.helper store
```

### 4. Instalar

```sh
sh servidor/instalar.sh
```

Pregunta el dominio y el correo, genera las claves internas en `servidor/.env` y arranca todo. La
primera vez tarda 10 minutos o más. Cuando termina muestra `SurPass está andando en https://…`.

**Guardá una copia de `servidor/.env` fuera del servidor** (por ejemplo, en un gestor de
contraseñas). Sin ese archivo no se puede abrir la base desde una copia, y si se pierde la clave
`JWT_SECRET` dejan de valer todos los QR y enlaces ya entregados.

### 5. Crear tu usuario

```sh
sh servidor/crear-administrador.sh
```

Pide correo, nombre y una contraseña de 12 caracteres o más. Después entrá a
`https://TU-DOMINIO` y activá el doble factor como en la PC de pruebas (Google Authenticator o
Microsoft Authenticator, y guardá los códigos de recuperación).

## El uso de todos los días

| Para | Comando (desde la carpeta `surpass` del servidor) |
|---|---|
| Pasar a la última versión (main) | `sh servidor/actualizar.sh` |
| Hacer una copia ya mismo | `sh servidor/copia.sh` |
| Volver a una copia | `sh servidor/restaurar.sh servidor/copias/surpass-AAAA-MM-DD.dump` |
| Quitarle el doble factor a una cuenta | `sh servidor/quitar-doble-factor.sh` |
| Ver si todo anda | `docker compose -f servidor/docker-compose.yml ps` |
| Ver qué pasó (últimas líneas) | `docker compose -f servidor/docker-compose.yml logs --tail 100 api` |

- **Actualizar** hace primero una copia de la base, baja el código nuevo de `main` y vuelve a
  arrancar. Mientras arranca (un par de minutos) el panel no responde: conviene hacerlo en un
  horario tranquilo.
- **Si el servidor se reinicia**, SurPass vuelve a arrancar solo.

## Copias de seguridad

- Todos los días a las 3 de la mañana (hora de Argentina) queda una copia en `servidor/copias`.
  Se guardan las de los últimos 14 días (se cambia con `COPIAS_DIAS` en `servidor/.env`).
  `actualizar.sh` y `restaurar.sh` hacen además una copia antes de cambiar nada.
- **Copias fuera del servidor:** si el servidor se pierde, las copias de `servidor/copias` se
  pierden con él. Por eso SurPass sube cada copia, cifrada, a un almacenamiento aparte, apenas se
  configura (ver abajo). Allá se guardan las de los últimos 60 días (`COPIAS_AFUERA_DIAS`).
  La clave que las cifra es `COPIAS_AFUERA_CLAVE`, en `servidor/.env`: **sin ella no se pueden
  abrir**, así que ese archivo tiene que estar guardado también fuera del servidor.
- **Recuperar una copia** vuelve toda la base a ese momento: lo cargado después se pierde.
  `restaurar.sh` pide escribir `si` para seguir y antes guarda cómo estaba.
- **Mudarse a otro servidor:** instalá SurPass en el nuevo con el mismo `servidor/.env` (copialo
  antes de correr `instalar.sh`), pasá la última copia y recuperala con `restaurar.sh`. Después
  cambiá el registro A del dominio a la IP nueva.

### Configurar las copias afuera

Sirve cualquier almacenamiento compatible con S3. Cloudflare R2 no cobra hasta 10 GB y alcanza de
sobra para un año de copias de varios barrios:

1. En [dash.cloudflare.com](https://dash.cloudflare.com), **R2** › **Create bucket**, con un nombre
   como `surpass-copias`.
2. **R2** › **Manage API tokens** › **Create API token**, con permiso **Object Read & Write** solo
   para ese bucket. Anotá el *Access Key ID*, el *Secret Access Key* y el *endpoint*
   (`https://<cuenta>.r2.cloudflarestorage.com`).
3. En el servidor, agregá al final de `servidor/.env`:

   ```sh
   COPIAS_AFUERA_ENDPOINT=https://<cuenta>.r2.cloudflarestorage.com
   COPIAS_AFUERA_BUCKET=surpass-copias
   COPIAS_AFUERA_ID=<Access Key ID>
   COPIAS_AFUERA_SECRETO=<Secret Access Key>
   ```

   Con Backblaze B2 o AWS va igual, sumando `COPIAS_AFUERA_REGION` (por ejemplo `us-west-004`).
4. Corré `sh servidor/instalar.sh`. A los pocos minutos
   `docker compose -f servidor/docker-compose.yml logs copias-afuera` dice a dónde sube.

**Traer una copia de afuera** (por ejemplo, en un servidor nuevo con el mismo `servidor/.env`):
`sh servidor/traer-copia.sh` muestra las que hay, y `sh servidor/traer-copia.sh
surpass-2027-01-15.dump` la baja a `servidor/copias`, lista para `restaurar.sh`.

### Enterarse si algo falla

Dos servicios gratis, con un correo cada uno:

- **Que el sistema anda:** en [uptimerobot.com](https://uptimerobot.com), un monitor *HTTP(s)* a
  `https://TU-DOMINIO/salud` cada 5 minutos. Responde bien solo si la API anda y la base contesta;
  si no, te llega un correo.
- **Que la copia diaria se hizo y subió:** en [healthchecks.io](https://healthchecks.io), un
  *check* con período de 1 día y gracia de 2 horas. Copiá su dirección de *ping* y agregala a
  `servidor/.env` como `COPIAS_AVISO_URL=https://hc-ping.com/...`; corré `instalar.sh`. SurPass
  avisa una vez por día que está todo bien, y avisa al toque si falta la copia, no se pudo subir o
  el disco pasó el 90 % (`DISCO_LIMITE`). Si un día no llega el aviso bueno, healthchecks.io te
  manda un correo.

Los registros de cada servicio rotan solos (cinco archivos de 10 MB), así que no llenan el disco.

## Lo que cambia respecto de la PC de pruebas

- **Mercado Pago real:** la API le da a Mercado Pago la dirección `https://TU-DOMINIO` para los
  avisos de pago, así que cada barrio puede cargar su cuenta en Expensas › Cobro en línea. El
  cobro simulado está apagado; para prenderlo (solo para probar), agregá `PAYMENTS_SIMULATOR=1`
  en `servidor/.env` y corré `instalar.sh` de nuevo.
- **Agente de los equipos:** si el servidor está en el barrio, en la misma red que los equipos,
  agregá a `servidor/.env`

  ```
  COMPOSE_PROFILES=agente
  AGENTE_ESCUCHA=192.168.1.10
  ```

  (en lugar de `192.168.1.10`, la IP del servidor en la red de los equipos) y corré `instalar.sh`
  de nuevo: el agente arranca con SurPass y escucha solo en esa dirección, puerto 8090. Ojo:
  Docker abre ese puerto por delante del cortafuegos, así que nunca pongas ahí una dirección
  pública. Cada equipo se suma con `sh servidor/agregar-equipo.sh` y la clave que da **Equipos**. Cómo se configura cada marca está en `local/LEEME.md`, «Conectar los equipos reales».
  Si el servidor está en la nube, el agente corre en una PC del barrio con
  `SURPASS_API_URL=https://TU-DOMINIO` (la imagen `agent` del `Dockerfile`).
- **Correo para los enlaces (opcional):** con una cuenta de correo que mande por SMTP (la de tu
  dominio, Gmail con una contraseña de aplicación, Brevo, Amazon SES…), agregá a `servidor/.env`

  ```
  SMTP_URL=smtps://USUARIO:CLAVE@smtp.tu-proveedor.com:465
  MAIL_FROM=SurPass <avisos@TU-DOMINIO>
  ```

  y corré `instalar.sh` de nuevo. Desde ahí, los enlaces de activación y de cambio de contraseña
  que genera la administración salen solos al correo de la persona (el panel dice a qué
  dirección); igual se pueden mandar por WhatsApp. Si el usuario o la clave tienen símbolos,
  escribilos con `%` (por ejemplo `@` es `%40`). Sin estas líneas, todo sigue como antes.
- **Límite de intentos de ingreso por conexión:** además del freno por correo, una conexión que
  junta 20 contraseñas mal en 15 minutos queda frenada, y el freno de un correo vale solo para la
  conexión que insistió: quien conoce el correo de alguien ya no le bloquea el ingreso.
- **El enlace del invitado** abre desde cualquier teléfono, porque el dominio es público.
- **La cámara** del navegador funciona en todos lados (pide HTTPS, que ahora hay).

## Si algo no anda

- **El navegador dice que la conexión no es segura** apenas instalado: Caddy está pidiendo el
  certificado; esperá un par de minutos. Si sigue, revisá que el dominio apunte a la IP del
  servidor (`ping`) y que los puertos 80 y 443 estén abiertos, también en el panel del proveedor.
  Lo que dijo Caddy se ve con `docker compose -f servidor/docker-compose.yml logs caddy`.
- **`instalar.sh` dice que SurPass no pudo arrancar:** copiá el texto de arriba y mandalo a soporte.
- **Falta lugar en el disco:** `df -h` muestra cuánto queda. Las imágenes viejas se borran con
  `docker image prune -f`.

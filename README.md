# SurPass

Plataforma de control de acceso para countries, clubes y barrios privados, de Sistemas Informáticos del Sur.

Un solo sistema para la guardia, la administración y los propietarios. Cada barrio es un cliente aislado
dentro de la misma plataforma, y una administradora o empresa de seguridad puede operar varios barrios.

## Estado

Fase 1, entrega 1 de 7: base de la plataforma.

| Listo | Qué hace |
| --- | --- |
| Base de datos | Organizaciones, barrios, usuarios, roles, accesos, puestos y auditoría, con aislamiento por barrio en la propia base |
| Ingreso | Correo y contraseña, sesión por token de 12 horas |
| Roles y permisos | 13 roles en tres ámbitos (plataforma, organización, barrio) y la matriz de permisos de la fase 1 |
| API | Organizaciones, barrios, accesos de un barrio y alta de usuarios con rol |

Lo que sigue: panel de administración con padrón de lotes y personas, y después el puesto de guardia.

## Estructura

```
apps/api            API (NestJS + PostgreSQL)
  migrations/       Esquema de la base, en archivos .sql numerados
  src/db            Conexión, transacciones por barrio y migraciones
  src/auth          Contraseñas, tokens e ingreso
  src/authz         Roles, ámbitos y matriz de permisos
  src/platform      Organizaciones, barrios, accesos y usuarios
  src/audit         Registro de auditoría
  test/             Pruebas (corren contra un PostgreSQL real)
```

## Puesta en marcha local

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
```

## Pruebas

```bash
pnpm test        # toda la suite
pnpm typecheck
```

Las pruebas usan la base `surpass_test`, la vacían y aplican las migraciones al empezar.

## Cómo se aíslan los barrios

Toda tabla con datos de un barrio lleva `community_id` y una política de seguridad por fila en
PostgreSQL. La API se conecta con un rol sin privilegios y fija el barrio de cada operación dentro
de una transacción (`Database.withCommunity`). Sin barrio en contexto esas tablas se ven vacías, y
la base rechaza escribir una fila a nombre de otro barrio. Un error de programación en la API no
alcanza para cruzar datos entre barrios.

## Glosario del código

| En el código | En el producto |
| --- | --- |
| `organization` | Administradora o empresa de seguridad con varios barrios |
| `community` | Barrio, country o club |
| `gate` | Acceso o portería |
| `guard_post` | Puesto de guardia |
| `role_assignment` | Rol de un usuario en un ámbito |

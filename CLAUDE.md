# SurPass: guía para trabajar en este repositorio

Producto de Sistemas Informáticos del Sur. Control de acceso para countries, clubes y barrios
privados. El dueño del producto (Matías) no revisa código: valida entregas funcionando. Toda
comunicación, mensajes de error de la API, comentarios y nombres de pruebas van en español
rioplatense. Los identificadores del código van en inglés (ver glosario en README.md).

## Comandos

- `pnpm test` corre toda la suite (Jest, contra PostgreSQL real en `surpass_test`).
- `pnpm typecheck` y `pnpm build`.
- En `apps/api`: `pnpm migrate`, `pnpm create-super-admin`, `pnpm dev`.
- Base local: `docker compose up -d`, o un PostgreSQL 16 con `apps/api/scripts/dev-db.sql` aplicado.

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

## Decisiones tomadas

- SQL escrito a mano con `pg`, sin ORM, para tener control total sobre las políticas por fila.
- Validación de entradas con zod (`parseBody`).
- Contraseñas con scrypt de Node; tokens JWT HS256 de 12 horas. El usuario y sus roles se leen de
  la base en cada pedido, así una baja tiene efecto inmediato.
- Hardware soportado: solo ZKTeco, Dahua y Hikvision (fase 2).

## Pendiente conocido de esta base

- Activación de cuenta y fijado de contraseña para usuarios dados de alta por un administrador.
- Doble factor obligatorio para administradores y super admin.
- Límite de intentos de ingreso.
- Permisos ajustables por barrio (hoy rige la matriz de fábrica).

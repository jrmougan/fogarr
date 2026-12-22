# 0009 — Trabajos en segundo plano y copias de seguridad: cómo convive pg-boss con el migrador y qué se decidió sin revisión

- **Estado:** aplicado; cinco decisiones **confirmadas por el mantenedor el 2026-12-20** (apartado 3); la sexta la sustituyó [`0012`](0012-trabajos-de-hogar.md), confirmada el 2026-12-18.
- **Fecha:** 2026-12-09
- **Ámbito:** `@/core/jobs`, `@/core/backup`, `fogarr worker`, `fogarr backup`, `fogarr restore`. Cambio: [`docs/cambios/2026-12-09-trabajos-y-copias.md`](../cambios/2026-12-09-trabajos-y-copias.md).

## 1. pg-boss y el esquema de la base de datos

pg-boss 12.41.0 guarda sus colas en tablas propias y las crea y migra él mismo al arrancar. fogarr tiene su migrador (`fogarr migrate`, SQL plano con sha256), sus tipos generados (`pnpm db:types`) y la regla de un único `Pool` por proceso. Lo decidido:

| Asunto | Decisión |
|---|---|
| Dónde vive | En el esquema `pgboss` de la misma base de datos. Nada de pg-boss en `public` |
| Quién lo crea | pg-boss, en `start()`. No hay migración de fogarr para él: copiar su SQL a `apps/server/migrations` obligaría a mantenerlo a mano en cada subida de pg-boss, y una migración ya aplicada no se puede editar |
| `fogarr migrate` | No lo conoce ni lo toca. Solo mira `core_schema_migration` y `public`. Una base recién migrada **no tiene** esquema `pgboss` hasta que arranca el servidor (probado) |
| `pnpm db:types` / `db:types:check` | Excluyen `pgboss.*` (`apps/server/scripts/db-types.ts`): `schema.ts` es igual exista o no el esquema. El CI comprueba los tipos antes de arrancar ningún servidor; en local, tras arrancarlo, también pasa |
| Conexiones | pg-boss **no abre un segundo pool**: recibe un adaptador (`executeSql`) sobre el `Pool` del proceso (`getPool()`), que solo se nombra en `src/bootstrap.ts`. `@/core/jobs` no importa `pg` |
| Permisos del rol | El rol de la aplicación necesita poder crear un esquema en su base de datos. Con el Compose de ejemplo es el dueño de la base; con un rol recortado, la cola no arranca y el servidor lo registra (apartado 3.1) |
| Subidas de pg-boss | Son subidas de esquema: pg-boss migra `pgboss` al arrancar la versión nueva. Con dos réplicas en versiones distintas, la más antigua avisa y sigue. Hay que pasar `core/jobs/runner.int.test.ts` |
| Copias | El esquema `pgboss` **no entra** en las copias (`pg_dump --exclude-schema=pgboss`) y `fogarr restore` no lo toca (3.2) |

Dependencias que arrastra (todas ya publicadas con la antigüedad mínima; ninguna excepción nueva): `cron-parser`, `rrule-temporal`, `serialize-error` y, como dependencia «peer» **obligatoria**, `@opentelemetry/api` 1.10.0, que pg-boss importa de forma estática aunque no se configure telemetría. No se ha añadido al catálogo como dependencia directa: la instala pnpm por ser «peer». Efecto medido en la imagen (arm64): `node_modules` de 40 a 44 MB, imagen de 275 a 279 MB, memoria en reposo de 96 a 108 MiB.

## 2. Cómo se ejecutan los trabajos

- Un trabajo se declara con `defineJob({ name, cron?, handler, retryLimit?, retryDelaySeconds?, expireInSeconds?, exclusive?, catchUp? })`. Los del núcleo los reúne `coreJobs(env)` en `src/bootstrap.ts`; los de los módulos llegan por `manifest.jobs` (el núcleo no importa módulos).
- `FOGARR_WORKER=inline` (por defecto): el servidor programa y ejecuta. `FOGARR_WORKER=off`: el servidor solo encola y un segundo contenedor con la misma imagen ejecuta `fogarr worker`.
- Por defecto: 3 reintentos con espera creciente desde 30 s, 15 minutos de plazo por ejecución. Un trabajo con `cron` usa una cola **exclusiva** de pg-boss (índice único sobre el nombre mientras está en cola o en curso): con dos procesos no se ejecuta dos veces ni a la vez.
- Los manejadores reciben `(payload, { id, attempt, signal, now })`. El reloj llega inyectado. Se registran el nombre, el identificador, el intento y el mensaje de error; **nunca** los datos del trabajo. Los datos de un trabajo no deben llevar secretos: se guardan en claro en `pgboss.job`.
- Parada: `jobs.stop()` espera hasta 15 s a los trabajos en curso; pasado el plazo aborta su `signal` y pg-boss los devuelve a la cola. `stop_grace_period` de Compose es 40 s (10 s de HTTP + 15 s de trabajos + margen).

## 3. Decisiones conservadoras, confirmadas por el mantenedor el 2026-12-20

1. **Si la cola no arranca, el servidor sigue atendiendo HTTP.** Lo registra como error y lo reintenta cada 30 s. La alternativa (no arrancar) deja a la familia sin aplicación por un fallo de un servicio secundario; el coste es que las copias y purgas no se ejecutan hasta que se arregle y hoy solo se ve en el registro (`/admin/status` es v1).
2. **`pgboss` fuera de las copias.** Es estado transitorio y reconstruible; restaurar trabajos a medias de otra instalación reejecutaría cosas. Consecuencia: tras restaurar, los trabajos encolados y no ejecutados se pierden; las programaciones se vuelven a crear al arrancar.
3. **Las copias manuales se llaman `fogarr-manual-<versión>-<fecha>` y la rotación no las borra.** RF-NUC-130 exige «exactamente 7 ficheros `fogarr-<versión>-<fecha>.sql.gz`»: si las manuales compartieran nombre, una copia hecha a mano antes de una operación delicada expulsaría una automática o sería borrada a los siete días. Las manuales las borra quien las hizo.
4. **`fogarr restore` no pisa nada sin confirmación explícita.** Siempre dice qué copia es, sobre qué base de datos (sin contraseña) y qué va a borrar. Con terminal pregunta (sobre una base sin datos basta «s»; con datos hay que escribir el nombre de la base de datos); sin terminal exige `--yes`, y si el destino tiene usuarios u hogares, además `--overwrite` (`--yes` solo no basta: un guion contra la base equivocada no borra nada). Restaura con `psql --single-transaction`: si falla, la base queda como estaba. Los adjuntos anteriores se apartan en `attachments.antes-de-restaurar-<fecha>`, no se borran. Rechaza copias corruptas, sin cabecera de fogarr, de una versión posterior o con migraciones que la imagen no conoce.
5. **Zona horaria de los cron: la del proceso** (`TZ`; UTC si no se define). No hay zona horaria «de la instancia» y la copia no es de ningún hogar.
6. **`forEachHousehold` no entra.** Exige decidir qué miembro y qué permisos tiene el actor de sistema; ningún trabajo de este cambio es de hogar. *Llegó después, con el primer trabajo de hogar: [`0012`](0012-trabajos-de-hogar.md).*

## 4. Lo que queda fuera

Aviso por correo del fallo (parte de RF-NUC-130; el panel `/admin/backups` y el aviso en `/admin/status` existen desde `docs/cambios/2026-12-20-administracion-de-la-instancia.md`), exportación por hogar (RF-NUC-134), copias cifradas o fuera de la máquina, y el aviso de arranque cuando el servidor PostgreSQL es más nuevo que el cliente de la imagen (`03-tenancy-y-seguridad.md`, 8.4).

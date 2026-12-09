# Trabajos en segundo plano (pg-boss), limpiezas y copias de seguridad

- **Estado:** aplicado (PR #20)

## Por qué

Sexto cambio de la fase 1. `@/core/jobs` es un hueco: nadie llama a la purga de adjuntos,
las tablas de límites, sesiones y verificaciones crecen sin tope y la única copia de
seguridad es el volcado previo a migrar.

## RF afectados

- RF-NUC-74: se completa; la purga pasa a ser el trabajo diario `core.attachments.purge`.
- RF-NUC-130: parcial; trabajo, retención y constancia del fallo. Sin panel, correo ni `/admin/status`.
- RF-NUC-131: se implementa; se concretan en `docs/spec/01-nucleo.md` el nombre y la confirmación.
- RF-NUC-132: se completa: nombre con la versión anterior y retención de 3.
- RF-NUC-160: parcial; solo la caducidad de las claves a los 30 días.
- RNF-NUC-05: parcial; trabajos idempotentes y seguros con dos procesos.
- RF-NUC-133 y RF-NUC-134: no entran (v1).

## Decisiones conservadoras, pendientes de confirmar

Se aplicó sin revisión previa; donde la especificación no decide se tomó lo más prudente
(siguen por confirmar: `docs/decisiones/0009-trabajos-y-copias.md`, apartado 3):

- **Si la cola no arranca**, el servidor sigue atendiendo HTTP, lo registra como error
  y lo reintenta cada 30 s.
- **El esquema `pgboss` no entra en las copias**: es estado transitorio que pg-boss
  reconstruye al arrancar. Restaurar no lo toca.
- **Las copias manuales se llaman `fogarr-manual-…`** y la rotación nunca las borra:
  la retención solo cuenta las automáticas (`fogarr-<versión>-<fecha>.sql.gz`).
- **`fogarr restore`** pide confirmación escrita; sin terminal exige `--yes`, y sobre
  una base con usuarios, además `--overwrite`. Restaura en una transacción: si falla, la
  base queda como estaba. Los adjuntos anteriores se apartan, no se borran.
- **Zona horaria de los cron**: la del proceso (`TZ`; UTC si no se define).
- **`forEachHousehold`** no entra: exige decidir qué miembro y qué permisos tiene el
  actor de sistema, y ningún trabajo de este cambio es de hogar.

## Alcance

- **Contrato y esquema**: sin cambios y sin migraciones. pg-boss instala y migra su propio
  esquema `pgboss` al arrancar; `fogarr migrate` no lo conoce y `db:types` lo excluye
  (`docs/decisiones/0009-trabajos-y-copias.md`).
- **Servidor, cola**: `@/core/jobs` con pg-boss 12.41.0 sobre el `Pool` del proceso (sin un
  segundo pool): `defineJob`, cron, reintentos con espera creciente, `enqueue`, colas
  exclusivas (un trabajo no se solapa consigo mismo entre procesos) y parada con plazo.
  `FOGARR_WORKER=inline` lo ejecuta en el servidor; con `off` lo hace `fogarr worker`. Los
  trabajos de los módulos llegan por `manifest.jobs`.
- **Trabajos**: `core.attachments.purge` (diario; purga y área temporal de subidas),
  `core.maintenance.cleanup` (cada hora; ventanas de `core_rate_limit`, sesiones y
  verificaciones vencidas, claves de idempotencia de más de 30 días) y `core.backup.run`
  (`FOGARR_BACKUP_CRON`).
- **Copias**: `@/core/backup` con `pg_dump` y `psql` de la imagen (cliente 18, ya
  incluido). Fichero con cabecera (versión y migraciones), escrito como `.partial` y
  renombrado al terminar, modo 600 en carpeta 700, contraseña solo por el entorno.
  `fogarr backup [--with-attachments]` y `fogarr restore <fichero>`, que rechaza copias
  corruptas, sin cabecera o de una versión o esquema posterior. El resultado de la última
  copia se guarda en `core_instance_setting`.
- **Despliegue**: `FOGARR_BACKUP_CRON`, `FOGARR_BACKUP_KEEP`, `stop_grace_period` en
  Compose y cliente de PostgreSQL 18 en el trabajo de integración del CI.
- **Documentación**: `AGENTS.md`, `CHANGELOG.md`, `README.md`, `.env.example`,
  arquitectura, `docs/spec` y el registro de decisión.

## Fuera de alcance

- Recordatorios, notificaciones, eventos como trabajos y `forEachHousehold`.
- Panel `/admin/backups`, aviso por correo, `/admin/status` y exportación por hogar (v1).
- Limpiezas de lo que aún no existe: exportaciones, códigos de emparejamiento, dispositivos.
- Copias cifradas o fuera de la máquina.

## Tareas

- [x] Decisiones puras (nombres, retención, cabecera, plan de restauración) con pruebas.
- [x] `@/core/jobs` sobre pg-boss, arranque en `main.ts` y orden `fogarr worker`.
- [x] Trabajos de purga y de limpieza, con integración.
- [x] `@/core/backup`, trabajo `core.backup.run` y retención.
- [x] `fogarr backup`, `fogarr restore` y volcado previo con retención de 3.
- [x] Imagen: `image:check` con cola, trabajo programado y ciclo copia → restauración.
- [x] Documentación, `docs/spec` y esta propuesta como aplicada.

## Verificación

- Integración contra PostgreSQL 18: reintentos y fallo definitivo sin tumbar el proceso;
  dos instancias sin doble ejecución; parada con un trabajo en curso; arranque sin esquema
  `pgboss`; servidor vivo con la cola caída; registros sin datos del trabajo.
- Purga: solo huérfanos de más de 24 h y borrados de más de 30 días, nunca un enlazado
  (con mutación temporal); fichero y miniatura; idempotente; fichero ausente.
- Copias: ciclo copia → base vacía → restauración con recuentos y muestras; retención con
  reloj inyectado; permisos; contraseña fuera de los argumentos; fallo sin fichero válido;
  copia corrupta o posterior rechazada.
- `pnpm check`, `build`, `db:types:check`, `test:int`, `test:e2e` e `image:check` (tamaño y
  memoria antes y después; ciclo completo dentro del contenedor).

#!/bin/sh
# Arranque del contenedor del servidor (docs/arquitectura/03-tenancy-y-seguridad.md, 8.4).
# Si un paso falla, el contenedor termina con un error legible y NO arranca.
# Todo se ejecuta con Node sobre el código compilado (`/app/dist`): sin TypeScript ni pnpm.
set -eu

log() { echo "[fogarr] $*"; }

cd /app

# (1) Entorno: sin variables obligatorias o con secretos de ejemplo no se arranca.
#     Las variantes <NOMBRE>_FILE (secretos de Docker) las resuelve el propio servidor.
fogarr check-env

# (2) Espera a PostgreSQL. Solo se reintenta ESTO: una migración que falla no se repite.
fogarr db-wait

# (3) Aborta si la base de datos fue migrada por una versión más nueva que esta imagen y
# (4) hace un volcado previo en /data/backups/pre-migrate-* si hay datos y migraciones
#     pendientes. Sin volcado no se migra.
fogarr pre-migrate

# (5) Migraciones pendientes, UNA sola vez, cada una en su transacción. `fogarr migrate` toma
#     un bloqueo consultivo (es seguro con varias réplicas) y aborta si una migración ya
#     aplicada ha cambiado.
if ! fogarr migrate; then
  log "La migración ha fallado. El servidor no arranca."
  log "Los datos siguen en la base de datos; si había migraciones pendientes, hay además un volcado previo en ${FOGARR_DATA_DIR:-/data}/backups (pre-migrate-*.sql.gz)."
  log "Para volver a la versión anterior: docs/instalacion.md, apartado «Volver atrás»."
  exit 1
fi
fogarr post-migrate

# (6) Semillas idempotentes de datos de sistema de cada módulo.
fogarr seed

# (7) Servidor.
log "Arrancando el servidor en el puerto ${PORT:-3000}"
exec "$@"

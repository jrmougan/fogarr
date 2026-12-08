#!/bin/sh
# Recorta el árbol de dependencias de producción de la imagen (etapa `deps`).
# Solo quita lo que NO se usa en el contenedor; `pnpm image:check` arranca la imagen
# resultante (migraciones con la CLI de Prisma, semillas, servidor) para comprobarlo.
set -eu
cd "$1"

# Cliente de Prisma: compiladores de consultas de otras bases de datos (el servidor solo
# usa PostgreSQL y la variante «fast»), y mapas de fuente.
find @prisma/client/runtime -type f \( \
  -name '*mysql*' -o -name '*sqlite*' -o -name '*sqlserver*' -o -name '*cockroachdb*' \
  -o -name '*small_bg*' -o -name '*.map' \) -delete

# Dependencias de `prisma studio` y `prisma dev` (interfaz y PostgreSQL embebido): la
# imagen solo ejecuta `prisma migrate deploy`. Los paquetes que la CLI carga al arrancar
# (@prisma/studio-core, @prisma/dev, remeda, valibot, fast-check…) se conservan, y con ellos
# sus dependencias: `react`, `scheduler`, `@radix-ui/*`, `d3-*` y un `mysql2` propio de la
# CLI. Están en la imagen, pero el servidor no los importa. Se irán cuando las migraciones
# se apliquen sin la CLI de Prisma (01-stack.md, apartado 6).
rm -rf @prisma/streams-local @prisma/query-plan-executor @electric-sql \
       react-dom elkjs @visx @types csstype lodash

# Fuentes TypeScript duplicadas y cachés.
rm -rf effect/src .cache

du -sm . | awk '{ print "prune-node-modules: " $1 " MB en node_modules" }'

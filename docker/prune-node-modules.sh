#!/bin/sh
# Recorta el árbol de dependencias de producción de la imagen (etapa `deps`).
# Solo quita lo que NO se usa en el contenedor; `pnpm image:check` arranca la imagen
# resultante (migraciones, semillas, servidor) para comprobarlo.
set -eu
cd "$1"

# Tipos, mapas de fuente y cachés: en el contenedor solo se ejecuta JavaScript.
rm -rf @types csstype .cache
find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

du -sm . | awk '{ print "prune-node-modules: " $1 " MB en node_modules" }'

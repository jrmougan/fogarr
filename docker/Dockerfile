# syntax=docker/dockerfile:1
# Imagen del SERVIDOR de fogarr: API + web (ficheros estáticos) + CLI, en UN proceso de Node.
# La aplicación móvil no forma parte de ella. Diseño: docs/arquitectura/01-stack.md, apartado 6.
# Contexto de compilación: la raíz del monorepo.
#   docker build -f docker/Dockerfile -t fogarr .
#   docker build -f docker/Dockerfile --target importer -t fogarr:importer .   # con `import-killbill`
#
# Debian slim y no Alpine: evita problemas de sharp con musl.

# ---- build: compila el servidor (esbuild) y la web (Vite) -----------------------------
FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.26.0
WORKDIR /repo
COPY . .
# Solo el servidor, la web y lo que necesitan (no las dependencias nativas de la aplicación).
RUN pnpm install --frozen-lockfile --filter "@fogarr/server..." --filter "@fogarr/web..." --filter "fogarr"
# Ninguno de los dos builds necesita base de datos ni secretos.
#   web:      vite build + precompresión (.br y .gz)          → apps/web/dist
#   servidor: esbuild (main.ts y cli.ts)                      → apps/server/dist
RUN pnpm --filter @fogarr/web build && pnpm --filter @fogarr/server build

# ---- deps: UN único árbol con las dependencias de producción de terceros --------------
# Los paquetes `@fogarr/*` ya van dentro de `dist` (son `devDependencies` del servidor) y el
# `mysql2` del catálogo es opcional (`--no-optional`): fogarr no instala ninguno de los dos.
# En el árbol solo queda lo que el servidor importa (`build.mjs` lo comprueba): las
# migraciones las aplica la propia CLI `fogarr` con `pg`, sin herramientas aparte.
#
# `sharp` (adjuntos) trae su binario y libvips como dependencias OPCIONALES por plataforma
# (`@img/sharp-linux-<arch>` y `@img/sharp-libvips-linux-<arch>`), que `--no-optional` deja
# fuera: se copian del árbol de `build` (pnpm instaló ahí solo los de ESTA arquitectura y
# glibc) a `node_modules/@img`, donde `sharp` los resuelve. La última línea rompe el build si
# `sharp` no carga o no sabe escribir WebP.
FROM build AS deps
COPY docker/prune-node-modules.sh /usr/local/bin/prune-node-modules.sh
RUN pnpm --filter @fogarr/server deploy --prod --no-optional --legacy /out \
 && sh /usr/local/bin/prune-node-modules.sh /out/node_modules \
 && mkdir -p /out/node_modules/@img \
 && cp -RL /repo/node_modules/@img/sharp-* /out/node_modules/@img/ \
 && cd /out \
 && node -e "require('sharp')({create:{width:8,height:8,channels:3,background:'#fff'}}).webp().toBuffer().then((b)=>{if(b.subarray(8,12).toString()!=='WEBP')process.exit(1)})"

# Igual, con las opcionales (`mysql2`), para la imagen `importer`.
FROM build AS deps-importer
COPY docker/prune-node-modules.sh /usr/local/bin/prune-node-modules.sh
RUN pnpm --filter @fogarr/server deploy --prod --legacy /out \
 && sh /usr/local/bin/prune-node-modules.sh /out/node_modules \
 && cd /out \
 && node -e "require('sharp')({create:{width:8,height:8,channels:3,background:'#fff'}}).webp().toBuffer().then((b)=>{if(b.subarray(8,12).toString()!=='WEBP')process.exit(1)})"

# ---- node: de la imagen oficial solo se usa el binario --------------------------------
FROM node:24-bookworm-slim AS node

# ---- runner-base: todo lo que se ejecuta, salvo node_modules ---------------------------
# Debian bookworm-slim (la misma base de `node:24-bookworm-slim`) con el binario `node` de
# la imagen oficial y nada más: sin npm, corepack, yarn ni pnpm (unos 30 MB menos). En el
# contenedor no se instala nada.
FROM debian:bookworm-slim AS runner-base
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# Cliente de PostgreSQL 18 (`pg_dump` para el volcado previo a las migraciones y las copias,
# 03-tenancy-y-seguridad.md, 8.3 y 8.4; `pg_restore` y `psql` para restaurar). Debe ser de
# la misma versión mayor que el servidor, así que sale del repositorio de PGDG. Del paquete
# `postgresql-client-18` se extraen solo los tres binarios: instalado entero arrastra Perl
# (unos 60 MB) para unos envoltorios que aquí no se usan. `libpq5` y el resto de
# bibliotecas SÍ se instalan con apt. La última línea rompe el build si faltase alguna.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends libpq5 liblz4-1 libzstd1 zlib1g libreadline8 \
 && cd /tmp && apt-get download postgresql-client-18 \
 && dpkg-deb -x postgresql-client-18_*.deb /tmp/pg \
 && install -m 755 /tmp/pg/usr/lib/postgresql/18/bin/pg_dump /tmp/pg/usr/lib/postgresql/18/bin/pg_restore /tmp/pg/usr/lib/postgresql/18/bin/psql /usr/local/bin/ \
 && rm -rf /tmp/pg /tmp/*.deb \
 && apt-get purge -y curl \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/* \
 && node --version && pg_dump --version && pg_restore --version && psql --version

ENV NODE_ENV=production \
    PORT=3000 \
    FOGARR_DATA_DIR=/data \
    FOGARR_WEB_DIR=/app/public \
    NODE_OPTIONS=--max-old-space-size=256

# Usuario no root (uid 1001) y volumen /data con el propietario correcto.
RUN groupadd --system --gid 1001 fogarr \
 && useradd --system --uid 1001 --gid fogarr --home-dir /app --shell /usr/sbin/nologin fogarr \
 && mkdir -p /data /app && chown fogarr:fogarr /data /app

WORKDIR /app
# 1) El servidor y la CLI compilados (`dist/main.js`, `dist/cli.js`), sin mapa de metadatos.
COPY --from=build /repo/apps/server/dist ./dist
# 2) Las migraciones (SQL plano, una carpeta por propietario) que aplica `fogarr migrate`.
COPY --from=build /repo/apps/server/migrations ./migrations
COPY --from=build /repo/apps/server/package.json ./
# 3) La web: ficheros estáticos que sirve el propio servidor.
COPY --from=build /repo/apps/web/dist ./public
COPY docker/healthcheck.js ./healthcheck.js
RUN rm -f dist/meta.json

COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY --chmod=755 docker/fogarr /usr/local/bin/fogarr

# Para limpiar solo las imágenes viejas de fogarr (docs/instalacion.md, apartado 7).
LABEL org.opencontainers.image.title="fogarr"

USER fogarr
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD ["node", "/app/healthcheck.js"]
ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "/app/dist/main.js"]

# ---- importer (opcional) --------------------------------------------------------------
# Igual que la imagen normal, pero su árbol de dependencias incluye el `mysql2` del catálogo
# (el que importa `fogarr import-killbill`). Solo añade ese paquete: pesa prácticamente lo
# mismo. Se usa una vez, para migrar desde killbill.
FROM runner-base AS importer
COPY --from=deps-importer /out/node_modules ./node_modules

# ---- runner: la imagen por defecto (`docker build` sin `--target`) --------------------
# 4) El único árbol de dependencias: terceros, solo producción, sin opcionales.
FROM runner-base AS runner
COPY --from=deps /out/node_modules ./node_modules

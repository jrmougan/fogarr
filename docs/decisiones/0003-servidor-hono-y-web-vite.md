# 0003 — Servidor Hono sobre Node y web React + Vite

- **Estado:** decidido por el mantenedor.
- **Fecha:** 2026-12-08
- **Ámbito:** marco del servidor y construcción de la web. Sustituye la parte correspondiente de la revisión 2 de `docs/arquitectura/01-stack.md` y `05-clientes-y-api.md`. No cambia el lenguaje, el contrato de API, la base de datos ni la aplicación móvil.
- **Origen:** síntesis del debate en [`0002-debate-de-stack.md`](./0002-debate-de-stack.md) (en especial los apartados 5 y 6).

## 1. Contexto

- El esqueleto de fogarr usaba Next.js 16 como servidor único: API, web (Server Components), trabajador de pg-boss dentro del proceso y CLI.
- El debate de pila (`0002`) concluyó, con consenso de los seis defensores y los tres jueces, que **Next.js sobraba como servidor**: el diseño ya prohibía las Server Actions y obligaba a que todo pasara por `/api/v1`; la imagen pesaba 1,16 GB por el doble árbol de `node_modules`; y los Server Components añadían superficie de ataque en servidores que terceros actualizan tarde.
- Quedaba abierta la interfaz: una sola (Expo universal) o dos (web React DOM + aplicación React Native). Nadie aportó datos propios sobre la interfaz única.
- El debate desmontó además dos premisas de la documentación: que killbill aporta una web densa de escritorio reutilizable (es falso) y que portar killbill justifica la pila (la razón real es ejecutar las mismas reglas en servidor y en clientes sin conexión).

## 2. Decisión

1. **El servidor es un proceso Node 24 con Hono** (`hono` 5.0.0 + `@hono/node-server` 2.1.11): API oRPC bajo `/api/v1`, Better Auth bajo `/api/auth`, MCP, salud, tiempo real, trabajador de pg-boss y CLI `fogarr`. No contiene React.
2. **La web es una aplicación aparte, `apps/web`: SPA con React 19, Vite 8, TanStack Router, TanStack Query y Tailwind 4 sobre Radix.** Se compila a ficheros estáticos que el mismo servidor Hono sirve desde la misma imagen Docker, con respaldo a `index.html`. No hay Server Components, Server Actions ni renderizado en servidor.
3. **Las aplicaciones de Android e iOS siguen en Expo / React Native.** Hay **dos interfaces** (web y móvil) que comparten reglas, tipos, esquemas, contrato, cliente de API, *hooks* y textos en `packages/`.
4. **Se mantienen** TypeScript de extremo a extremo, el contrato oRPC + zod con OpenAPI, Prisma 7 + PostgreSQL 18, Better Auth, pg-boss y el resto de decisiones no afectadas.
5. **Se aplican los cambios baratos del apartado 6.1 de `0002`**: imagen Docker con un único árbol de dependencias y presupuesto de tamaño en CI, límite de memoria, Prisma fijado a versión exacta con bloqueo de la rama 8, política de actualizaciones, declaración del push de Expo como dependencia de un tercero sin acuerdo de nivel de servicio, capa SQL tipada con migraciones en la base local de la aplicación, vectores JSON de las reglas de dominio, componentes genéricos de tabla, formulario y detalle en la web, y corrección de las premisas falsas de `01-stack.md` y `05-clientes-y-api.md`.

Decisiones de detalle tomadas por arquitectura al aplicar lo anterior (justificadas en `docs/arquitectura/`). **No las decidió el mantenedor**: valen mientras no diga lo contrario, y la primera está pendiente de su confirmación expresa:

| Punto | Elección | Dónde |
|---|---|---|
| Rama de Hono (**pendiente de confirmación del usuario**: decidió Hono, no la rama) | 5.0.0, publicada el mismo día de la decisión (la 4 solo recibe parches de seguridad hasta abril de 2027); repliegue documentado a 4.13.24 sin cambiar código | `01-stack.md` §2.2; `05-clientes-y-api.md` §9.8; `99-preguntas-abiertas.md` AR-1 |
| Enrutador de la SPA | TanStack Router, por ficheros, con división de código por ruta | `01-stack.md` §2.3 |
| Montaje HTTP | oRPC por su adaptador `fetch`, Better Auth por `auth.handler(request)`, MCP por el transporte web estándar del SDK: Hono queda como pegamento sustituible | `02-arquitectura-modular.md` §2.1 |
| Autenticación de la web | Cookie de sesión de Better Auth del mismo origen; guarda de ruta en el cliente; CSRF por `SameSite=Lax`, comprobación de `Origin` y tipos de contenido | `03-tenancy-y-seguridad.md` §5.1 |
| Empaquetado | esbuild compila servidor y CLI; un único `node_modules` de producción; sin pnpm ni `tsx` en la imagen; objetivo ≤ 350 MB | `01-stack.md` §6 |
| i18n | `use-intl` en web y aplicación; `use-intl/core` en el servidor | `04-convenciones.md` §6 |
| Contrato de módulo | Cuatro sitios: paquete compartido, servidor, web (`apps/web/src/modules/<id>`) y aplicación | `02-arquitectura-modular.md` §3 |

## 3. Alternativas descartadas

Todas están descritas, con sus ventajas y sus costes, en [`0002-debate-de-stack.md`](./0002-debate-de-stack.md), apartado 3.

| Alternativa | Por qué no | Referencia en `0002` |
|---|---|---|
| Mantener Next.js 16 como servidor (con enmiendas) | Su propio defensor dejó de recomendarla: marco de renderizado en un papel ajeno, imagen de 1,16 GB, superficie RSC | §3.1, §4.2 |
| Interfaz única con Expo universal (`apps/app`) | Hipótesis sin datos ni precedente auto-alojado; `react-native-web` sin primitivas de escritorio; retrasaría el hito de sustituir killbill. **Descartada por ahora**, sin prototipo previo; puede reabrirse sin tocar servidor ni paquetes | §3.2, §6.2 |
| Fastify 5 en lugar de Hono | Válida; se prefiere Hono porque oRPC, Better Auth y MCP ya hablan `Request`/`Response` estándar y el marco queda reducido a un fichero. Fastify 6 ya está en alfa | §4.4 |
| Hono en la rama 4 | Fin de vida anunciado (abril de 2027) antes de que fogarr llegue a terceros | §5.2 |
| Laravel + Filament | Dos lenguajes y reglas duplicadas con el requisito móvil tal como está escrito | §3.3 |
| Flutter, Kotlin Multiplatform | Segundo lenguaje desconocido, reglas duplicadas o web sobre *canvas*, relé push propio | §3.4, §3.5 |
| Go + SQLite | Segundo lenguaje, autenticación a mano, choca con WebP y con piezas ya especificadas sobre PostgreSQL. Se reabre si la medición real en hardware pequeño lo exige | §3.6 |
| Cambiar de ORM (Drizzle, Kysely) o adoptar un motor de sincronización externo | Descartados por quienes los propusieron; se revisará el ORM cuando Prisma 8 o Drizzle 1.0 sean estables | §6.2 |

## 4. Consecuencias

**Positivas**

- Un proceso sin capa de renderizado y una imagen con un solo árbol de dependencias: objetivo ≤ 350 MB (antes 1,16 GB), comprobado en CI.
- Desaparecen `instrumentation.ts`, `import "server-only"`, `--conditions=react-server`, `proxy.ts` y la distinción entre componentes de servidor y de cliente. La frontera servidor/cliente pasa a ser el límite entre workspaces, verificable con dependency-cruiser.
- La web y la aplicación leen y escriben por **exactamente** la misma API con los mismos *hooks*: una sola vía de datos que probar.
- El marco HTTP es sustituible: lo propio de Hono se concentra en `apps/server/src/app.ts` y `core/http`.

**Costes y riesgos asumidos**

- **Cada pantalla `web + app` se escribe dos veces** (unas 70 en las especificaciones actuales). Es el mayor coste recurrente; se contiene con *hooks* compartidos, componentes genéricos en la web y la regla «una pantalla no contiene reglas».
- La web ya no recibe datos precargados desde el servidor: la primera pintura depende de una llamada a la API (se mitiga con la precarga en el `loader` de las rutas y la división de código).
- Hay que **rehacer el esqueleto**: sustituir la capa Next.js de `apps/server`, crear `apps/web` y reescribir Dockerfile, CI y reglas de límites. Se conservan `packages/*`, `apps/mobile`, Prisma y los servicios del núcleo.
- Hono 5.0.0 es una versión mayor recién publicada y `esbuild` y `@tanstack/router-plugin` son piezas nuevas en el repositorio.
- **Tamaño de la imagen: medido en el esqueleto y por encima del objetivo** (410 MB en amd64 y 429 MB en arm64, frente a ≤ 350 MB; límite 450 MB), todavía sin Better Auth, pg-boss ni `sharp`. La causa es la CLI de Prisma, que ocupa unos 165 de los 202 MB de `node_modules`; la salida (migrar sin la CLI o subir el presupuesto) está sin decidir (`01-stack.md`, apartado 6; `99-preguntas-abiertas.md`, AR-4). **Memoria en reposo: 134 MiB** en arm64 nativo (objetivo ≤ 150), sin medir todavía en el equipo de referencia; se mide antes de la primera versión pública en una Raspberry Pi 4 o un NAS.

**Trabajo que desencadena**

- Documentos de arquitectura 01 a 05 revisados (revisión 3).
- Especificaciones de módulo: sustituir las rutas `apps/server/src/modules/<id>/ui` por `apps/web/src/modules/<id>`, retirar las menciones a Server Components, a `next-intl` y a la siembra de caché desde el servidor, y llevar a la API lo que antes hacía una página en servidor (en el núcleo: creación del código de emparejamiento desde `/pair`, vista previa de invitaciones).
- Esqueleto: lista en `docs/arquitectura/05-clientes-y-api.md`, apartado 8.2.

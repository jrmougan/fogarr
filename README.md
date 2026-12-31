# fogarr

ERP de hogar modular, de código abierto y auto-alojado. Gastos compartidos, listas,
mascotas, vehículos y mantenimiento de la casa en un solo sitio, para hogares de
cualquier número de personas.

fogarr son dos piezas:

- **El servidor**, que instalas tú con Docker en un NAS, un mini-PC, una Raspberry Pi o un
  VPS. Es un solo contenedor que sirve la API y la web. Tus datos viven ahí.
- **La aplicación móvil** nativa para **Android e iOS**, que se conecta a tu servidor.

> **Estado: en desarrollo, sin ninguna versión publicada.** La web ya cubre Gastos, Listas,
> Mascotas, Vehículos y Mantenimiento, además de recordatorios, agenda, contactos, documentos y
> copias de seguridad. Lo que conviene saber antes de instalarlo:
>
> - No hay imagen de Docker publicada: se compila en tu máquina al instalar.
> - La aplicación móvil no está en las tiendas; tiene Listas y Gastos, y el resto se abre en la web.
> - El servidor no envía correo: las invitaciones y los enlaces para cambiar la contraseña se
>   entregan a mano.
> - Los avisos al móvil y la lectura de tickets no se han probado todavía con servicios reales.

## Módulos

| Módulo | Qué hará | Especificación |
|---|---|---|
| Gastos (`expenses`) | Gastos compartidos, repartos, liquidaciones, presupuestos, tickets por foto | [`docs/spec/02-gastos.md`](docs/spec/02-gastos.md) |
| Listas (`lists`) | Lista de la compra y otras listas, también sin conexión | [`docs/spec/03-listas.md`](docs/spec/03-listas.md) |
| Mascotas (`pets`) | Fichas, cartilla sanitaria, medicación y cuidados | [`docs/spec/04-mascotas.md`](docs/spec/04-mascotas.md) |
| Vehículos (`vehicles`) | Repostajes, mantenimiento, ITV, seguros | [`docs/spec/05-vehiculos.md`](docs/spec/05-vehiculos.md) |
| Mantenimiento (`maintenance`) | Tareas periódicas, averías y contratos de la vivienda | [`docs/spec/06-mantenimiento.md`](docs/spec/06-mantenimiento.md) |

El núcleo (hogares, miembros, permisos, adjuntos, recordatorios, actividad) está descrito
en [`docs/spec/01-nucleo.md`](docs/spec/01-nucleo.md), y la visión general en
[`docs/spec/00-vision-y-alcance.md`](docs/spec/00-vision-y-alcance.md).

## Instalar el servidor con Docker

**Sigue la guía: [`docs/instalacion.md`](docs/instalacion.md).** Explica paso a paso cómo instalar,
entrar con HTTPS, hacer copias, actualizar, volver atrás y restaurar, y qué hacer cuando algo falla.

En resumen, con Docker y Compose:

```bash
git clone https://github.com/jrmougan/fogarr.git fogarr && cd fogarr
cp .env.example .env
# Edita .env ANTES de arrancar: FOGARR_URL, FOGARR_SECRET (openssl rand -base64 48)
# y POSTGRES_PASSWORD (openssl rand -hex 24). Con los valores de ejemplo no arranca nada.
docker compose up -d --build --wait
```

El puerto 3000 (`FOGARR_PORT`) se abre a toda la red, sin cifrar: en un VPS, pon HTTPS antes de usarlo. Con
`docker-compose.https.yml`, o `FOGARR_BIND=127.0.0.1` si ya tienes un proxy, solo se entra por HTTPS. Si
`FOGARR_URL` no es una dirección de tu red, `/setup` pide un código que está en `docker compose logs app`.
Una vez dentro, quien administra la instalación ve en «Administración» si algo falla (también las copias),
crea cuentas, genera enlaces de contraseña y pide copias; restaurar una se hace en la terminal.
`GET /api/health` dice si el servidor está bien, y `GET /api/v1/meta`, qué versión de la API ofrece.
El contenedor está pensado para funcionar con 512 MB de memoria (`FOGARR_MEM_LIMIT`).

**Servicios de terceros.** El servidor no llama a ningún servicio externo que no
configures, con una excepción prevista: las notificaciones push de la aplicación móvil
(`FOGARR_PUSH=expo`, valor por defecto) se envían a través del servicio push de Expo, un
tercero sin garantía ni acuerdo de nivel de servicio que las entrega a Google y Apple.
`FOGARR_PUSH=off` lo evita. Solo viajan el token del dispositivo, un título y un cuerpo
genéricos («Gastos · Tienes un aviso nuevo») y un identificador opaco; con
`FOGARR_PUSH_CONTENT=full`, el texto real. Hasta que exista la aplicación publicada (con su
proyecto de Expo, FCM y APNs) ningún móvil recibe avisos push.

**Entrar con un proveedor externo (SSO, opcional).** fogarr admite un proveedor OpenID
Connect, como Authelia, Authentik o Keycloak. Crea en él un cliente confidencial con el flujo
de código de autorización, los ámbitos `openid email profile` y esta URL de retorno:

```
https://casa.ejemplo.org/api/auth/callback/oidc
```

y define en `.env`:

```bash
FOGARR_OIDC_ISSUER=https://auth.ejemplo.org    # idéntico al `issuer` que publica el proveedor
FOGARR_OIDC_CLIENT_ID=fogarr
FOGARR_OIDC_CLIENT_SECRET=…                    # o FOGARR_OIDC_CLIENT_SECRET_FILE
```

Aparece «Entrar con SSO» junto al acceso con contraseña, que sigue funcionando aunque el
proveedor no responda. Quien ya tiene cuenta entra una vez con su contraseña y la vincula en
«Cuenta → Seguridad» (el correo debe ser el mismo y estar verificado en el proveedor). Quien
no la tiene es rechazado, salvo con `FOGARR_OIDC_AUTO_REGISTER=true` **y**
`FOGARR_REGISTRATION=open`, que crean la cuenta en el primer acceso. Solo se ha probado con un
proveedor simulado, todavía con ninguno real.

## Aplicación móvil

Vive en [`apps/mobile`](apps/mobile) (Expo SDK 58, un solo código para Android e iOS).
Todavía no está publicada en las tiendas. Para probarla hace falta un *build* de
desarrollo (Android Studio o Xcode):

```bash
pnpm install
pnpm mobile:android   # o: pnpm mobile:ios (solo en macOS)
pnpm dev:mobile
```

Al abrirla pide la dirección de tu servidor, comprueba que es un fogarr compatible y
te pide emparejarla con tu cuenta.

## Desarrollo

Requisitos: Node 24, pnpm 12 (`corepack enable`) y Docker para la base de datos.

```bash
pnpm install
docker compose -f docker-compose.dev.yml up -d
cat > apps/server/.env <<'ENV'
DATABASE_URL=postgresql://fogarr:fogarr@localhost:5432/fogarr
FOGARR_URL=http://localhost:5173
FOGARR_SECRET=un-valor-largo-solo-para-desarrollo-0123456789
ENV
pnpm db:migrate       # aplica las migraciones SQL pendientes
pnpm db:seed          # datos de sistema de cada módulo
pnpm dev              # web en http://localhost:5173 · API en http://localhost:3000
```

`pnpm dev`, `pnpm start`, `pnpm db:migrate`, `pnpm db:status`, `pnpm db:seed`,
`pnpm db:types` y la CLI
(`pnpm --filter @fogarr/server cli <orden>`) leen `apps/server/.env` si existe; las
variables ya exportadas en el entorno tienen prioridad. `pnpm start` necesita además un
`pnpm build` previo y, como sirve la web él mismo, `FOGARR_URL=http://localhost:3000`
(con el valor de desarrollo, `http://localhost:5173`, la comprobación de `Origin`
rechazaría las escrituras). `pnpm test:int` y `pnpm test:e2e` NO leen ese fichero:
exporta `DATABASE_URL` antes. Vite escucha
solo en `localhost`; para probar desde otro dispositivo de la red, `FOGARR_DEV_LAN=true pnpm dev:web`.

En desarrollo hay dos procesos: el servidor (Hono, puerto 3000, solo API) y Vite (puerto
5173), que sirve la web con recarga en caliente y reenvía `/api` al servidor. En producción
no hay Vite: `pnpm build` deja la web como ficheros estáticos y el servidor los sirve.

| Orden | Qué hace |
|---|---|
| `pnpm check` | Lint, límites entre capas y módulos, tipos, pruebas unitarias, i18n, compatibilidad de la API y especificación. No incluye la aplicación |
| `pnpm check:mobile` | Límites, tipos y pruebas de la aplicación, que está congelada |
| `pnpm spec:check` | Comprueba los requisitos de `docs/spec` y sus citas, y dice cuántos tienen ya una prueba |
| `pnpm build` | Compila la web (Vite) y el servidor (esbuild). No necesita base de datos |
| `pnpm start` | Arranca el servidor compilado sirviendo la web compilada (como en la imagen) |
| `pnpm test` | Pruebas unitarias de los paquetes, el servidor y la web (sin base de datos ni red) |
| `pnpm test:int` | Pruebas de integración contra PostgreSQL (`DATABASE_URL`) |
| `pnpm test:e2e` | Compila y recorre la web con Playwright contra el servidor compilado |
| `pnpm image:check` | Compila la imagen Docker, mide su tamaño y la arranca con Docker Compose |
| `pnpm lint` / `pnpm typecheck` | Por separado |
| `pnpm api:generate` | Regenera `packages/api/openapi.json` desde el contrato |
| `pnpm db:migrate` / `pnpm db:status` | Aplica las migraciones SQL pendientes / las lista sin cambiar nada |
| `pnpm db:types` | Regenera los tipos de la base de datos (`apps/server/src/core/db/schema.ts`) tras añadir una migración |

### Estructura

```
apps/server     Servidor: API REST (/api/v1), CLI y base de datos (Hono + oRPC + Kysely + PostgreSQL). Sin interfaz
apps/web        Web: SPA de React + Vite + TanStack Router. Son ficheros estáticos que sirve el servidor
apps/mobile     Aplicación para Android e iOS (Expo + React Native)
packages/core   Reglas comunes: dinero, fechas, permisos, contrato del núcleo, textos, tokens de diseño
packages/api    Contrato completo de la API, cliente tipado compartido y documento OpenAPI
packages/modules/<id>   Parte compartida de cada módulo: descriptor, dominio, contrato, hooks, textos
docs/           Arquitectura (docs/arquitectura), decisiones (docs/decisiones), especificaciones (docs/spec)
                y propuestas de cambio (docs/cambios)
```

La web y la aplicación consumen **la misma API** con **el mismo cliente tipado**; la API
está documentada en `GET /api/v1/openapi.json`. La guía de trabajo para quien contribuye
(personas o agentes) está en [`AGENTS.md`](AGENTS.md).

`docs/spec` es la única especificación. Los cambios grandes se proponen antes en una página
([`docs/cambios`](docs/cambios/README.md)) y las pruebas citan el requisito que cubren;
`pnpm spec:check` lo comprueba e informa de cuántos requisitos tienen ya prueba.

Cómo contribuir: [`CONTRIBUTING.md`](CONTRIBUTING.md). Cómo comunicar una vulnerabilidad en
privado: [`SECURITY.md`](SECURITY.md). Cambios por versión: [`CHANGELOG.md`](CHANGELOG.md).
Las preguntas de producto todavía sin decidir están reunidas en
[`docs/spec/99-preguntas-abiertas.md`](docs/spec/99-preguntas-abiertas.md).

## Migrar desde killbill

fogarr sustituye a killbill y trae una herramienta de migración (`fogarr import-killbill`, con modo de
simulación `--dry-run`), que por ahora solo se usa para ensayos: la guía es
[`docs/ensayo-migracion-killbill.md`](docs/ensayo-migracion-killbill.md). El plan completo está en
[`docs/spec/07-migracion-desde-killbill.md`](docs/spec/07-migracion-desde-killbill.md).

## Licencia

Copyright (C) 2026 fogarr contributors.

[GNU Affero General Public License v3.0 o posterior](LICENSE) (`AGPL-3.0-or-later`).
[`LICENSE-APP-STORE.md`](LICENSE-APP-STORE.md) añade un permiso adicional para distribuir
la aplicación en tiendas; su texto está pendiente de una revisión legal, que se hará antes
de aceptar contribuciones externas.

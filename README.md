# fogarr

ERP de hogar modular, de código abierto y auto-alojado. Gastos compartidos, listas,
mascotas, vehículos y mantenimiento de la casa en un solo sitio, para hogares de
cualquier número de personas.

fogarr son dos piezas:

- **El servidor**, que instalas tú con Docker en un NAS, un mini-PC, una Raspberry Pi o un
  VPS. Es un solo contenedor que sirve la API y la web. Tus datos viven ahí.
- **La aplicación móvil** nativa para **Android e iOS**, que se conecta a tu servidor.

> **Estado: esqueleto en construcción.** Este repositorio contiene la estructura
> ejecutable (monorepo, esquema inicial, contrato de la API, registro de módulos, web y
> aplicación con pantallas provisionales), pero todavía **no hay funcionalidad de
> usuario** más allá de instalar y entrar. No es utilizable aún para llevar una casa.
>
> Lo que **falta** respecto a la arquitectura, para que nadie lo dé por hecho:
>
> - **Autenticación**: solo la de la web con correo y contraseña (asistente de
>   instalación, inicio y cierre de sesión, registro por invitación, perfil y cambio de
>   contraseña). El servidor no envía correo: una contraseña olvidada se restablece con un
>   enlace que se genera en el servidor (más abajo). Faltan el emparejamiento de
>   dispositivos y las claves de API.
>   Dentro, la web sigue enseñando pantallas provisionales, sin datos.
> - **Servicios del núcleo**: existen los adjuntos (subida segura y descarga con control
>   de acceso; solo los usa la imagen de perfil). No existen recordatorios, notificaciones,
>   sincronización, tiempo real ni MCP (el servidor MCP para agentes no entra en la primera
>   versión utilizable: llegará después). El trabajador en segundo plano existe: purga los
>   adjuntos borrados, limpia sesiones y registros caducados y hace la copia de seguridad
>   diaria.
> - **Base de datos**: el esquema es un subconjunto (el núcleo y una tabla o dos por
>   módulo, no los modelos completos de las especificaciones).
> - **Web**: solo la carcasa: portada, navegación generada desde los módulos, panel con
>   widgets provisionales y una pantalla provisional por módulo. El gallego y el inglés
>   están a medias: lo que falta se muestra en español. (La web no funcionará sin conexión, por diseño: eso lo hace la
>   aplicación móvil.)
> - **Aplicación móvil**: solo la carcasa, con la cola de escrituras sin conexión y la
>   subida de fotos (hoy, la imagen de perfil). No hay lectura sin conexión ni
>   sincronización.
> - **Migración desde killbill**: la herramienta valida y planifica, pero no carga datos.
> - **Imagen Docker**: pesa 279 MB sin comprimir en `linux/arm64`; el objetivo es 350 MB
>   y el límite 450 MB. La medida es **sin** las dependencias que aún no están (el SDK de MCP…). Las cifras de memoria en una Raspberry Pi están sin medir.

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

Necesitas Docker con Compose. Dos ficheros y un comando:

```bash
git clone <URL-de-este-repositorio> fogarr && cd fogarr
cp .env.example .env
# Edita .env ANTES de arrancar: FOGARR_URL, FOGARR_SECRET (openssl rand -base64 48)
# y POSTGRES_PASSWORD (openssl rand -hex 24)
docker compose up -d --build
```

El servidor queda en `http://localhost:3000` (puerto configurable con `FOGARR_PORT`): la
web en `/` y la API en `/api/v1`, las dos servidas por el mismo proceso. Al arrancar valida
la configuración, aplica las migraciones de la base de datos y ejecuta las semillas.
Compruébalo con:

```bash
curl http://localhost:3000/api/health    # {"status":"ok","version":"…","db":"ok"}
curl http://localhost:3000/api/v1/meta   # identidad y versión de la API
```

**Edita `.env` antes del primer arranque.** Con los valores de ejemplo no arranca nada: ni
la aplicación ni la base de datos (PostgreSQL fija la contraseña solo al crear su volumen).
Si cambias `POSTGRES_PASSWORD` después de que la base de datos se haya creado, la
aplicación se queda fuera («password authentication failed») y sus registros
(`docker compose logs app`) explican las dos salidas: volver a poner la contraseña
anterior o, en una instalación nueva sin datos, `docker compose down -v && docker compose up -d`
(borra los volúmenes).

El contenedor de la aplicación está pensado para funcionar con 512 MB de memoria
(`mem_limit` en `docker-compose.yml`, ajustable con `FOGARR_MEM_LIMIT`).

Para usarlo fuera de casa hace falta HTTPS (un proxy inverso como Caddy o Traefik) o una
VPN. La aplicación móvil solo acepta `http://` hacia redes locales y hacia direcciones IP
de VPN de malla como Tailscale (rango `100.64.0.0/10`); con un nombre `*.ts.net` exige
HTTPS (`tailscale cert`). Todavía no hay imagen publicada; `--build` la compila desde el
código (unos 229 MB sin comprimir).

**Servicios de terceros.** El servidor no llama a ningún servicio externo que no
configures, con una excepción prevista: las notificaciones push de la aplicación móvil
(`FOGARR_PUSH=expo`, valor por defecto) se envían a través del servicio push de Expo, un
tercero sin garantía ni acuerdo de nivel de servicio que las entrega a Google y Apple.
`FOGARR_PUSH=off` lo evita. Solo viajan el token del dispositivo, un título y un cuerpo
genéricos («Gastos · Tienes un aviso nuevo») y un identificador opaco; con
`FOGARR_PUSH_CONTENT=full`, el texto real. Hasta que exista la aplicación publicada (con su
proyecto de Expo, FCM y APNs) ningún móvil recibe avisos push.

**Contraseña olvidada.** El servidor no envía correo. Quien administra la instalación
genera en el servidor un enlace de un solo uso, válido una hora, y se lo entrega a esa
persona (también vale para recuperar la cuenta del propio administrador):

```bash
docker compose exec app fogarr user reset-password ana@ejemplo.org
```

La orden no pide ni muestra ninguna contraseña: imprime el enlace
(`…/reset-password#token=…`), con el que se fija una nueva en la web. Al usarlo se cierran
todas las sesiones de esa cuenta; un enlace nuevo anula los anteriores.

**Verificación en dos pasos.** Cada persona puede activarla en «Cuenta → Seguridad» con una
aplicación de autenticación (TOTP). Al activarla recibe diez códigos de recuperación de un
solo uso. Quien pierda el móvil y los códigos necesita que se la quites en el servidor
(cierra todas sus sesiones; la contraseña no cambia):

```bash
docker compose exec app fogarr user disable-2fa ana@ejemplo.org
```

Si cambias `FOGARR_SECRET`, los segundos factores ya activados dejan de funcionar y hay que
quitarlos con esa misma orden.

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

**Copias de seguridad**: todo el estado está en la base de datos (volumen `fogarr_db`) y
en los adjuntos (volumen `fogarr_data`).

- **Automática.** Cada noche a las 03:00 (`FOGARR_BACKUP_CRON`, en la zona horaria de
  `TZ`; UTC si no se define) el servidor vuelca la base de datos en
  `/data/backups/fogarr-<versión>-<fecha>.sql.gz` y conserva las 7 últimas
  (`FOGARR_BACKUP_KEEP`). No incluye los adjuntos, y está en la misma máquina: copia el
  volumen `fogarr_data` a otro sitio. Si la copia falla, hoy solo se ve en los registros
  del contenedor (`docker compose logs app`).
- **A mano**, con o sin adjuntos (estas no se borran solas):

  ```bash
  docker compose exec app fogarr backup --with-attachments
  ```

- **Antes de cada actualización** con cambios en la base de datos, el arranque hace un
  volcado `pre-migrate-<versión anterior>-<fecha>.sql.gz` (se conservan 3).
- **Restaurar**, con el servidor parado. La orden dice qué copia es, sobre qué base de
  datos y qué va a borrar, y pide confirmación; si algo falla, la base de datos queda como
  estaba. No admite copias de una versión posterior a la de la imagen:

  ```bash
  docker compose stop app
  docker compose run --rm --no-deps --entrypoint fogarr app restore /data/backups/<fichero>
  docker compose up -d app
  ```

Una copia contiene los datos de **todos** los hogares, sin cifrar: guárdala en un sitio
privado.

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
muestra el hogar de muestra con una pestaña por módulo.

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
| `pnpm check` | Lint, límites entre capas y módulos, tipos, pruebas unitarias, i18n, compatibilidad de la API y especificación |
| `pnpm spec:check` | Comprueba los requisitos de `docs/spec` y sus citas, y dice cuántos tienen ya una prueba |
| `pnpm build` | Compila la web (Vite) y el servidor (esbuild). No necesita base de datos |
| `pnpm start` | Arranca el servidor compilado sirviendo la web compilada (como en la imagen) |
| `pnpm test` | Pruebas unitarias de todos los paquetes (sin base de datos ni red) |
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

fogarr sustituye a killbill y traerá una herramienta de migración de datos
(`fogarr import-killbill`, con modo de simulación `--dry-run`). Hoy solo existe su
esqueleto: todavía **no migra datos**. killbill no se apagará al terminar la web, sino
cuando la aplicación móvil tenga Listas y Gastos; hasta entonces solo habrá migraciones de
ensayo. El plan completo está en
[`docs/spec/07-migracion-desde-killbill.md`](docs/spec/07-migracion-desde-killbill.md).

## Licencia

Copyright (C) 2026 fogarr contributors.

[GNU Affero General Public License v3.0 o posterior](LICENSE) (`AGPL-3.0-or-later`).
[`LICENSE-APP-STORE.md`](LICENSE-APP-STORE.md) añade un permiso adicional para distribuir
la aplicación en tiendas; su texto está pendiente de una revisión legal, que se hará antes
de aceptar contribuciones externas.

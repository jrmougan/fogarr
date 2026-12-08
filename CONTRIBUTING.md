# Contribuir a fogarr

Gracias por querer ayudar. Este documento resume lo necesario; la guía de trabajo
detallada (estructura, reglas de importación, comandos) está en [`AGENTS.md`](AGENTS.md) y
las convenciones completas en
[`docs/arquitectura/04-convenciones.md`](docs/arquitectura/04-convenciones.md).

## Antes de escribir código

- Las funciones nuevas se especifican antes de implementarse: lee el documento del módulo
  en `docs/spec/` y, si lo que propones no está, abre primero una incidencia para
  discutirlo. `docs/spec` es la única especificación; cada requisito tiene un
  identificador `RF-<MOD>-nn` que no se renumera.
- Un **cambio grande** lleva antes una propuesta de una página en
  `docs/cambios/<AAAA-MM-DD>-<slug>.md`, que se revisa antes de implementar. Es grande si
  toca el contrato de la API o el esquema de la base de datos, afecta a más de un cliente
  (web y aplicación) o modifica requisitos. Plantilla y reglas:
  [`docs/cambios/README.md`](docs/cambios/README.md). Los cambios pequeños no dejan
  ningún fichero de planificación.
- Si trabajas con un agente de IA, los procedimientos están escritos como skills en
  `.agents/skills/` (implementar un requisito, añadir o ampliar un módulo, cambiar el
  contrato de la API); Claude Code las lee por los enlaces de `.claude/skills/`.
- La documentación, los comentarios y los mensajes de commit van en español con tildes
  correctas; los identificadores de código, en inglés.

## Preparar el entorno

```bash
pnpm install
docker compose -f docker-compose.dev.yml up -d   # PostgreSQL y un buzón de correo de pruebas
export DATABASE_URL=postgresql://fogarr:fogarr@localhost:5432/fogarr
export FOGARR_URL=http://localhost:5173          # en desarrollo la web la sirve Vite
export FOGARR_SECRET=$(openssl rand -base64 48)
pnpm db:migrate && pnpm db:seed
pnpm dev                                          # web: http://localhost:5173 · API: http://localhost:3000
```

Las tres variables también se pueden guardar en `apps/server/.env` (no se versiona).
`pnpm dev` arranca dos procesos: el servidor (solo API) y Vite, que sirve la web y reenvía
`/api` al servidor.

## Antes de enviar un cambio

```bash
pnpm check      # linter, fronteras entre capas y módulos, tipos, pruebas, textos, compatibilidad de la API y especificación
pnpm build      # web (Vite) y servidor (esbuild)
pnpm test:int   # pruebas de integración; necesitan DATABASE_URL
pnpm test:e2e   # la web contra el servidor compilado (Playwright; `pnpm --filter @fogarr/web exec playwright install chromium`)
```

Si tocas `docker/`, las dependencias del servidor o el empaquetado, ejecuta también
`pnpm image:check`: compila la imagen, comprueba que no supera los 450 MB y la arranca con
Docker Compose.

Todo cambio de comportamiento lleva su prueba, y la prueba que comprueba un criterio de
aceptación cita su requisito en el título (`it("RF-GAS-16: …")`): es lo único que marca un
requisito como implementado, y `pnpm spec:check` falla si se cita uno que no existe
([`04-convenciones.md`](docs/arquitectura/04-convenciones.md), apartado 10). Si el
comportamiento especificado cambia, `docs/spec` se edita en el mismo cambio. Al abrir el
*pull request* se rellena su plantilla: requisitos afectados, propuesta, especificación y
cómo se verificó.

Un cambio de esquema lleva su migración: un
fichero SQL nuevo en `apps/server/migrations/<propietario>/NNNN_<descripcion>.sql` (nunca
se edita una ya aplicada), seguido de `pnpm db:migrate` y de `pnpm db:types`, que regenera
`apps/server/src/core/db/schema.ts`; ese fichero va en el mismo cambio. Un cambio
del contrato de la API debe ser compatible hacia atrás (`pnpm api:check`). Si añades o mueves rutas de la web, incluye en el cambio
`apps/web/src/routeTree.gen.ts` (lo regenera `pnpm build`).

## Licencia de las contribuciones

fogarr se publica bajo [AGPL-3.0-or-later](LICENSE). Toda contribución se acepta bajo esa
misma licencia **junto con el permiso adicional** descrito en
[`LICENSE-APP-STORE.md`](LICENSE-APP-STORE.md), que permite distribuir la aplicación en
las tiendas de Apple y Google. La licencia y el permiso están decididos; el texto del
permiso está pendiente de una revisión legal, que se hará antes de aceptar contribuciones
externas.

Por ahora **no se exige firmar los commits** con el *Developer Certificate of Origin*
(la línea `Signed-off-by:` de `git commit -s`): el proyecto todavía no tiene colaboradores
externos. Cuando los haya se decidirá cómo se acredita el origen de cada contribución
(`docs/decisiones/0008-decisiones-de-alcance.md`, punto 8).

## Seguridad

No abras incidencias públicas para vulnerabilidades: sigue [`SECURITY.md`](SECURITY.md).

# Cambios del contrato de la API (`/api/v1`)

Dentro de `/api/v1` solo se admiten cambios aditivos (`docs/arquitectura/05-clientes-y-api.md`, apartado 3.2). Cada cambio del contrato sube `API_REVISION` (`src/revision.ts`), se anota aquí y regenera `openapi.json` (`pnpm api:generate`). Al publicar una versión se guarda la instantánea `snapshots/v1-r<N>.json`.

## Revisión 1 (sin publicar)

Esqueleto inicial:

- `core.meta.get` — `GET /api/v1/meta` (pública).
- `core.households.get` — `GET /api/v1/households/{householdId}`.
- `core.modules.list` — `GET /api/v1/households/{householdId}/modules`.
- Una ruta de listado de ejemplo por módulo: `expenses.expenses.list`, `lists.lists.list`, `pets.pets.list`, `vehicles.vehicles.list`, `maintenance.properties.list`.

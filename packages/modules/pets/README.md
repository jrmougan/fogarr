# Módulo «Mascotas» (`pets`)

Fichas, cartilla sanitaria, medicación y cuidados de tus mascotas.

- **Especificación**: [`docs/spec/04-mascotas.md`](../../../docs/spec/04-mascotas.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-pets`) | `packages/modules/pets/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API, MCP y datos iniciales | `apps/server/src/modules/pets/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/pets/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/pets/` | Solo la aplicación |
| Tablas (migraciones SQL) | `apps/server/migrations/pets/` | Solo el servidor |

## Estado actual

- En el servidor, la web y MCP: fichas, pesos, pautas preventivas, vacunas, desparasitaciones, medicación con sus tomas, visitas con coste, rutinas con turnos, «Hoy», próximos cuidados, ajustes, seguros, dieta, suministros, servicios, borrado definitivo e imprimibles (`docs/cambios/2026-12-20-modulo-mascotas.md` y `2026-12-22-mascotas-seguros-y-suministros.md`).
- Reglas puras en `src/domain/`: `care-plan-schedule.ts` (próxima fecha de una pauta), `medication-schedule.ts` (tomas) y `care-schedule.ts` (rutinas) y `supply-forecast.ts` (cuándo se acaba un suministro).
- Faltan: la búsqueda global; y todas las pantallas de la aplicación, cuyos *hooks* ya existen en `src/client/`.

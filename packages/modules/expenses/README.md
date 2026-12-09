# Módulo «Gastos» (`expenses`)

Divide gastos, fotografía tickets y salda cuentas.

- **Especificación**: [`docs/spec/02-gastos.md`](../../../docs/spec/02-gastos.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-expenses`) | `packages/modules/expenses/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API, MCP y datos iniciales | `apps/server/src/modules/expenses/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/expenses/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/expenses/` | Solo la aplicación |
| Tablas (migraciones SQL) | `apps/server/migrations/expenses/` | Solo el servidor |

## Estado actual (primer corte: `docs/cambios/2026-12-09-gastos-base.md`)

- **Dominio** (`src/domain/`, puro y con pruebas): `splits.ts` (reparto al céntimo por estrategia), `ledger.ts` (asientos de partida doble, saldos y plan de pagos), `categories.ts` (claves, paleta, iconos, conjunto efectivo), `split-draft.ts` (borrador del reparto que edita el formulario) y `policy.ts` (las decisiones pendientes de confirmar, cada una en una función o constante con nombre).
- **Contrato** (`src/contract/`): gastos, saldos, categorías, etiquetas, perfiles de reparto y ajustes (API revisión 12).
- **Hooks** (`src/client/`): `useExpenses`, `useExpenseList`, `useExpense` y sus mutaciones; `useBalances`; `useCategories`; `useTags`; `useSettings`; `useSplitEditor`.
- **Servidor**: un servicio por recurso en `apps/server/src/modules/expenses/server/`; el asiento del libro mayor y los eventos se escriben en la misma transacción que el gasto. Las categorías de sistema salen de `seed.ts` (`fogarr seed`).
- **Web**: inicio con filtros, alta, detalle, edición, saldos, categorías, etiquetas, ajustes y los widgets «Saldo» y «Últimos gastos».
- **Tablas**: nueve (`0001_init`, `0003_ledger_tags_profiles`), todas con su política RLS.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Ticket y OCR (apartado 3.3): líneas, escaneos, `ReceiptOcrProvider`, estrategia `ITEMIZED` y `useReceiptReview`.
2. Liquidaciones (3.5): pagos pendientes, confirmación y su efecto en los saldos (hoy los pendientes valen 0).
3. Presupuestos y gastos recurrentes (3.7); importación, exportación y analítica (3.8).
4. `expectedUpdatedAt` en la edición, los filtros `originModule`, `hasReceipt` e `include=settlements`, y los widgets que faltan.
5. Pantallas de la aplicación, proveedor de costes y herramientas MCP (v1: RF-GAS-57 y RF-GAS-58).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

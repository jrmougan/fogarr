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

## Estado actual (`docs/cambios/2026-12-09-gastos-base.md` y `2026-12-10-gastos-liquidaciones.md`)

- **Dominio** (`src/domain/`, puro y con pruebas): `splits.ts` (reparto al céntimo por estrategia), `ledger.ts` (asientos de partida doble, saldos y plan de pagos), `categories.ts` (claves, paleta, iconos, conjunto efectivo), `split-draft.ts` (borrador del reparto que edita el formulario), `settlements.ts` (estados de una liquidación, quién puede hacer qué, sus asientos y el saldo proyectado), `periods.ts` (periodos rápidos del listado) y `policy.ts` (las decisiones pendientes de confirmar, cada una en una función o constante con nombre).
- **Contrato** (`src/contract/`): gastos, saldos, liquidaciones, categorías, etiquetas, perfiles de reparto y ajustes (API revisión 13).
- **Hooks** (`src/client/`): `useExpenses`, `useExpenseList`, `useExpense` y sus mutaciones; `useBalances`; `useSettlements`, `usePendingSettlements`, `useSettlement` y `useSettlementActions`; `useCategories`; `useTags`; `useSettings`; `useSplitEditor`.
- **Servidor**: un servicio por recurso en `apps/server/src/modules/expenses/server/`; el asiento del libro mayor, los eventos y los avisos se escriben en la misma transacción que el gasto o la liquidación. Una liquidación cambia de estado con la fila bloqueada y una actualización condicionada al estado de partida. Las categorías de sistema salen de `seed.ts` (`fogarr seed`).
- **Web**: inicio con filtros y pagos intercalados, alta, detalle, edición, saldos con «Pagar» y «Me han pagado», historial y detalle de pagos, categorías, etiquetas, ajustes y los widgets «Saldo», «Pagos por confirmar» y «Últimos gastos».
- **Tablas**: diez (`0001_init`, `0003_ledger_tags_profiles`, `0004_settlements`), todas con su política RLS.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Ticket y OCR (apartado 3.3): líneas, escaneos, `ReceiptOcrProvider`, estrategia `ITEMIZED` y `useReceiptReview`.
2. Presupuestos y gastos recurrentes (3.7); importación, exportación y analítica (3.8), con el widget «Resumen del mes».
3. Los filtros `originModule` y `hasReceipt`, «cerrar para liquidar» (RF-GAS-42, v1) y el resto de avisos (RF-GAS-60, v1).
4. Pantallas de la aplicación, proveedor de costes y herramientas MCP (v1: RF-GAS-57 y RF-GAS-58).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

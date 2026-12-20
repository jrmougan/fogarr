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

## Estado actual (`docs/cambios/2026-12-09-gastos-base.md`, `2026-12-10-gastos-liquidaciones.md`, `2026-12-10-gastos-ticket-ocr.md`, `2026-12-10-gastos-presupuestos-y-recurrentes.md` y `2026-12-10-gastos-csv-y-analitica.md`)

- **Dominio** (`src/domain/`, puro y con pruebas): `splits.ts` (reparto al céntimo por estrategia), `ledger.ts` (asientos de partida doble, saldos y plan de pagos), `categories.ts` (claves, paleta, iconos, conjunto efectivo), `split-draft.ts` (borrador del reparto que edita el formulario), `settlements.ts` (estados de una liquidación, quién puede hacer qué, sus asientos y el saldo proyectado), `periods.ts` (periodos rápidos del listado) y `receipt.ts` (reparto por líneas con prorrateo de la diferencia), `receipt-scan.ts` (validación de la respuesta del modelo: vallas, reparación de truncado, límites y conversión a céntimos), `receipt-draft.ts` (borrador del desglose que edita el formulario), `recurring.ts` (fechas de una serie, siempre calculadas desde su ancla: fin de mes y bisiestos sin deriva, atrasos con tope), `budgets.ts` (presupuestos como reglas por meses que no se solapan, semáforo) y `policy.ts` (las decisiones pendientes de confirmar, cada una en una función o constante con nombre).
- **Contrato** (`src/contract/`): gastos, saldos, liquidaciones, categorías, etiquetas, perfiles de reparto ajustes, líneas del ticket, lecturas por OCR, presupuestos, series recurrentes, importación, exportación CSV y analítica (API revisión 16).
- **Hooks** (`src/client/`): `useExpenses`, `useExpenseList`, `useExpense` y sus mutaciones; `useBalances`; `useSettlements`, `usePendingSettlements`, `useSettlement` y `useSettlementActions`; `useCategories`; `useTags`; `useSettings`; `useSplitEditor`; `useOcrStatus`, `useReceiptScan`, `useReceiptReview` y `useReceiptLines`; `useBudgets`, `useSetBudget` y `useRemoveBudget`; `useRecurringSeries` y `useEndRecurringSeries`; `useImportExpenses`; `useAnalyticsSummary` y `useTopProducts`; `exportCsvPath` (ruta de la descarga).
- **Servidor**: un servicio por recurso en `apps/server/src/modules/expenses/server/`; el asiento del libro mayor, los eventos y los avisos se escriben en la misma transacción que el gasto o la liquidación. Una liquidación cambia de estado con la fila bloqueada y una actualización condicionada al estado de partida. Las categorías de sistema salen de `seed.ts` (`fogarr seed`). El OCR vive en `server/ocr/`: el puerto `ReceiptOcrProvider`, los proveedores `gemini`, `openrouter` y `openai-compatible` (HTTP directo con un `fetch` inyectable, sin SDK), la cadena con respaldo y el saneado de lo que se registra; `receipt-scans.service.ts` aplica permisos, límites y trazabilidad. Las pruebas usan un servidor HTTP local: no existe un proveedor «de prueba» dentro del servidor.
- **MCP** (`apps/server/src/modules/expenses/mcp/`): quince herramientas `expenses_*` sobre los mismos servicios (RF-GAS-58), con importes en céntimos enteros.
- **Web**: inicio con filtros y pagos intercalados, alta, detalle, edición, saldos con «Pagar» y «Me han pagado», historial y detalle de pagos, categorías, etiquetas, ajustes, el ticket (`components/receipt-section.tsx`, el mismo en el alta y en la edición) y los widgets «Saldo», «Pagos por confirmar» y «Últimos gastos».
- **Presupuestos y recurrentes**: `server/budgets.service.ts` (lo gastado es la misma suma que el resumen del listado) y `server/recurring.service.ts`. Las series las materializa el trabajo `expenses.recurring.materialize` (`server/recurring.job.ts`, cada hora): recorre los hogares `ACTIVE` con `forEachHousehold`, reclama cada ocurrencia con una actualización condicionada a `nextRunDate` y escribe el gasto, sus partes y su asiento en una transacción; el índice único `(householdId, seriesId, occurrenceDate)` es la segunda barrera. Actúa como sistema, sin miembro (`docs/decisiones/0012-trabajos-de-hogar.md`). Si una ocurrencia no se puede crear, la serie queda marcada y `OWNER` y `ADMIN` reciben un aviso por fallo, solo dentro de fogarr (`expenses.recurring.failed`). En la web: `/expenses/budgets`, `/expenses/recurring` y «Repetir» en el formulario.
- **Importación, exportación y analítica** (apartado 3.8): `domain/bank-csv.ts` (analizador propio de CSV: codificaciones, RFC 4180, límites, autodetección del mapeo, céntimos enteros; se ejecuta en el navegador), `domain/csv-export.ts` (celdas con las fórmulas neutralizadas) y `domain/analytics.ts`. En el servidor, `server/imports.service.ts` (todo o nada en una transacción; huella `sha256(ámbito|fecha|céntimos|concepto)` única por hogar, con sufijo `|n` para los repetidos de un mismo fichero; consulta también `expenses_import_tombstone`; `previewImport` da el estado de cada fila: nueva, ya importada, borrada antes o inválida; una fila con `includeDeleted` quita la lápida `DELETED` y vuelve con su huella; `removeExpense` escribe esa lápida al borrar un gasto importado), `server/exports.service.ts` (acotada a 50 000 gastos) y `server/analytics.service.ts` (sumas con `sumInt` agrupadas por fecha; los meses se pliegan en el dominio). En la web, `/expenses/import`, `/expenses/export`, `/expenses/analytics` (`components/charts.tsx`: SVG a mano, sin estilos en línea, cada gráfico con su tabla) y el widget «Resumen del mes».
- **Tablas**: diecisiete (`0001_init`, `0003_ledger_tags_profiles`, `0004_settlements`, `0005_receipts`, `0006_budgets_recurring`, `0007_import_tombstone`; `0011_import_tombstone_reason` añade el motivo de la lápida), todas con su política RLS.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Del ticket queda: el aviso de salud del proveedor (RF-GAS-30 CA2, v1), un trabajo que purgue la respuesta original a los 30 días (hoy es oportunista) y la aplicación (cámara nativa, HEIC, «Ticket pendiente»).
2. De la analítica queda el selector de rango y la vista por miembro en la interfaz (RF-GAS-55 CA2, v1; la API ya los admite). De presupuestos y recurrentes queda lo de v1: consumo por miembro y avisos de umbral (RF-GAS-50) y pausar, reanudar, poner fecha de fin y editar una serie (RF-GAS-52).
3. «Cerrar para liquidar» (RF-GAS-42, v1) y el resto de avisos (RF-GAS-60, v1).
4. Pantallas de la aplicación y proveedor de costes (v1: RF-GAS-57).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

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

## Estado actual (esqueleto)

- Descriptor real: identidad, navegación, permisos, entidades, eventos, widgets y nivel sin conexión.
- Una ruta de ejemplo en el contrato (`contract.expenses.expenses.list`), implementada en el servidor y consumida por el *hook* `useExpenses`.
- Una regla pura con sus tests en `src/domain/splits.ts`.
- Una pantalla provisional en la web y otra en la aplicación.
- Esquema inicial mínimo (`apps/server/migrations/expenses/0001_init.sql`), con su repositorio Kysely en `apps/server/src/modules/expenses/server/*.repo.ts`; el resto de tablas está marcado como `TODO` en esa migración.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Portar de killbill la lógica pura (`finance`, `splits`, `ledger`, `recurring`, `receipt`, `ocr_parser`, `bank-csv`, `currency`) con sus tests a `src/domain/`.
2. Completar los esquemas zod (`createExpenseSchema`, liquidaciones, ticket) y el contrato (apartado 5 de la especificación).
3. Completar el esquema: líneas de ticket, escaneos, liquidaciones, ledger, presupuestos, recurrentes y etiquetas. Cada bloque de tablas es una migración nueva: crear `apps/server/migrations/expenses/NNNN_<descripcion>.sql` (SQL plano, con sus `CHECK`, índices y claves ajenas compuestas `(householdId, <id>)`), aplicarla con `pnpm db:migrate`, regenerar los tipos con `pnpm db:types`, clasificar cada tabla en `apps/server/src/core/db/tables.ts` y declararla en `tables` del manifiesto de servidor.
4. Servicios, OCR (`ReceiptOcrProvider`), proveedor de costes y herramientas MCP en `apps/server/src/modules/expenses/`. El proveedor de costes y las herramientas MCP son v1 (`docs/spec/02-gastos.md`, RF-GAS-57 y RF-GAS-58): no forman parte del MVP.
5. *Hooks* `useSplitEditor` y `useReceiptReview` en `src/client/`, y después las pantallas web y de la aplicación (captura de ticket con cámara nativa).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

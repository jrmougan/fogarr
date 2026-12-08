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
| Modelos Prisma | `apps/server/prisma/schema/expenses.prisma` | Solo el servidor |

## Estado actual (esqueleto)

- Descriptor real: identidad, navegación, permisos, entidades, eventos, widgets y nivel sin conexión.
- Una ruta de ejemplo en el contrato (`contract.expenses.expenses.list`), implementada en el servidor y consumida por el *hook* `useExpenses`.
- Una regla pura con sus tests en `src/domain/splits.ts`.
- Una pantalla provisional en la web y otra en la aplicación.
- Esquema Prisma inicial mínimo; el resto de tablas está marcado como `TODO` en el fichero `.prisma`.

## Siguientes pasos

El orden de trabajo es siempre: dominio con tests → esquemas y contrato → servicios y API con pruebas de integración → *hooks* compartidos → pantallas web → pantallas de la aplicación → herramientas MCP.

1. Portar de killbill la lógica pura (`finance`, `splits`, `ledger`, `recurring`, `receipt`, `ocr_parser`, `bank-csv`, `currency`) con sus tests a `src/domain/`.
2. Completar los esquemas zod (`createExpenseSchema`, liquidaciones, ticket) y el contrato (apartado 5 de la especificación).
3. Completar el esquema Prisma (`apps/server/prisma/schema/expenses.prisma`): líneas de ticket, escaneos, liquidaciones, ledger, presupuestos, recurrentes y etiquetas.
4. Servicios, OCR (`ReceiptOcrProvider`), proveedor de costes y herramientas MCP en `apps/server/src/modules/expenses/`.
5. *Hooks* `useSplitEditor` y `useReceiptReview` en `src/client/`, y después las pantallas web y de la aplicación (captura de ticket con cámara nativa).

Un módulo no se da por terminado solo con la web: contrato + servidor + web + pantallas de la aplicación marcadas `web + app` + textos en `es`.

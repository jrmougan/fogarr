# Gastos: liquidaciones y cierre de los parciales del primer corte

- **Estado:** aplicado (PR #28)

## Por qué

El primer corte de Gastos calcula saldos y un plan «quién paga a quién», pero nadie puede
registrar un pago: la deuda solo crece. Sin liquidaciones el módulo no sustituye a killbill.
De paso se cierran los requisitos que el primer corte dejó a medias porque dependían de ellas.

## RF afectados

- `RF-GAS-37`, `RF-GAS-38`, `RF-GAS-39`, `RF-GAS-41`, `RF-GAS-43`: se implementan (servidor y web).
- `RF-GAS-40`: se implementa y pasa de v1 a MVP; se añade el criterio CA2.
- `RF-GAS-04`: se implementa CA5 (`expectedUpdatedAt`), que pasa de v1 al MVP.
- `RF-GAS-07`: se implementa la cronología mezclada (`include=settlements`) y el periodo rápido; se añade CA4. Siguen fuera `originModule` y «con ticket».
- `RF-GAS-35`, `RF-GAS-36`: completos (pagos pendientes y plan sobre el saldo proyectado).
- `RF-GAS-34`: se completa con los asientos `settlement:<id>:confirm` y `:void`.
- `RF-GAS-05` CA1, `RF-GAS-09` CA2 y CA3, `RF-GAS-18` CA3: se implementan.
- `RF-GAS-03`: se completa en la web (CA3: elegir el hogar en el alta; sin reparto, saldos ni pagos en el hogar personal).
- `RF-GAS-06`: el detalle enseña la actividad. Siguen fuera el ticket y la procedencia.
- `RF-GAS-56`: se implementa «Pagos por confirmar» y CA2; «Recientes» pasa a 10 gastos. «Resumen del mes» sigue pendiente (analítica).
- `RF-GAS-60` (v1): se adelantan solo los tres avisos de liquidación, por el canal dentro de fogarr. El requisito sigue siendo v1.
- `RF-GAS-42` (v1): no se toca.

## Alcance

- **Esquema**: `expenses/0004_settlements`: tabla `expenses_settlement` (con su política RLS, sin activarla) y `expenses_ledger_transaction.settlementId`.
- **Contrato** (revisión 13, aditivo): `expenses.settlements.{list,create,get,update,confirm,reject,cancel,void}`; `expenses.expenses.update` admite `expectedUpdatedAt`; `expenses.expenses.list` admite `include=settlements`; `expenses.settings` gana `settlementMethods`.
- **Servidor**: servicio de liquidaciones (transiciones con bloqueo de fila y actualización condicional), asientos en la misma transacción, eventos con auditoría y `changes`, avisos con `notify()`, entidad `settlement` resoluble.
- **Web**: saldar desde `/expenses/balances` («Pagar», «Me han pagado», confirmar, rechazar), `/expenses/settlements` y su detalle, widget «Pagos por confirmar», cronología mezclada, métodos de pago en los ajustes.
- **Documentación**: `docs/spec/02-gastos.md`, `AGENTS.md`, `CHANGELOG.md`, `packages/api/CHANGES.md` y el `README.md` del módulo.

## Fuera de alcance

- Ticket y OCR (3.3), presupuestos y recurrentes (3.7), importación, exportación y analítica (3.8), MCP, la aplicación y el importador de killbill.
- «Cerrar para liquidar» (`RF-GAS-42`) y fijar `SETTLING` desde el núcleo.
- Push y correo de los avisos; silenciar por tipo (núcleo).

## Decisiones conservadoras (confirmadas el 2026-12-18)

Cada una vive en un solo sitio (`domain/settlements.ts` o `domain/policy.ts`), con el valor por defecto de la especificación:

- Un administrador que declara un pago **propio** a un miembro que no puede actuar: nace `PENDING` (después puede confirmarlo en su nombre).
- La fecha de un pago sigue la regla de los gastos: como mucho un día en el futuro.
- La cronología enseña solo pagos `PENDING` y `CONFIRMED`; el filtro de pagador se aplica al deudor.
- Editar, cancelar y anular no avisan a nadie (quedan en la actividad).
- Al anular, `resolvedBy` pasa a ser quien anula.
- Se adelantan al MVP `RF-GAS-40`, `RF-GAS-04` CA5 y los tres avisos de `RF-GAS-60` (pago declarado, confirmado y rechazado; el resto de `RF-GAS-60` sigue en v1). Confirmado el 2026-12-18.

## Tareas

- [x] Dominio: estados, capacidades, asientos de confirmación y anulación, saldo proyectado; prueba de propiedad con secuencias aleatorias deterministas.
- [x] Migración `expenses/0004_settlements` y tipos regenerados.
- [x] Contrato, `API_REVISION` 13 y `openapi.json`.
- [x] Servicios y API, con pruebas de integración (saldos antes y después, concurrencia, permisos por rol, aislamiento, hogar archivado, avisos, actividad, `expectedUpdatedAt`).
- [x] Rutas nuevas en la batería genérica de aislamiento (`households.int.test.ts`).
- [x] *Hooks* compartidos (`use-settlements.ts`).
- [x] Web: saldos, historial, detalle, widget, cronología, ajustes; textos en `es`.
- [x] Pruebas de extremo a extremo en escritorio y móvil.
- [x] Auditoría de los requisitos MVP de 3.1, 3.2, 3.4, 3.5 y 3.6.
- [x] Documentación.

## Verificación

- Pruebas que citan su requisito: `packages/modules/expenses/src/domain/settlements.test.ts`, `periods.test.ts`, `apps/server/src/expenses-settlements.int.test.ts`, `apps/web/e2e/expenses/settlements.spec.ts`.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm db:types:check`, `pnpm test:int` y `pnpm test:e2e` en verde.

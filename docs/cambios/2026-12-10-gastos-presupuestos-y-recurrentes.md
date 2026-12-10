# Gastos: presupuestos y gastos recurrentes

- **Estado:** aplicado (PR #30)

## Por qué

Con gastos, saldos, liquidaciones y ticket hechos, a Gastos le faltan las dos cosas que en killbill se miraban cada mes: cuánto queda del presupuesto de cada categoría y los gastos que se repiten solos (alquiler, suscripciones). En killbill el presupuesto había que volver a fijarlo cada día 1 y los recurrentes solo se creaban si alguien abría el panel.

## RF afectados

- `RF-GAS-48`, `RF-GAS-49` y `RF-GAS-51`: se implementan en el servidor y en la web.
- `RF-GAS-46`: se completa (borrar una categoría reapunta también series y presupuestos; `BUDGET_CONFLICT`).
- `RF-GAS-05` CA3 y `RF-GAS-09`: se completan en lo que dependía de las series.
- `RF-GAS-49` gana CA5 y `RF-GAS-51` gana CA9 a CA11 (lo que la especificación no decía); se editan en `docs/spec/02-gastos.md` en este cambio.
- `RF-GAS-52` (v1): no cambia de prioridad. De él existe solo la lista de series con «Terminar», que `RF-GAS-51` CA8 necesita.
- `RF-GAS-56`: ningún widget depende solo de presupuestos; «Resumen del mes» sigue pendiente de la analítica.

## Decisiones

Confirmada por el mantenedor (pregunta 6): los presupuestos los gestiona cualquier `MEMBER`; las categorías, solo `ADMIN`.

**Pendientes de confirmar** (se ha tomado la opción conservadora):

1. **Actor de los trabajos de hogar** ([`0012`](../decisiones/0012-trabajos-de-hogar.md)): `forEachHousehold` entrega un ámbito sin miembro ni permisos, con la base de datos acotada al hogar y actor `system`. No es un `HouseholdContext`.
2. El gasto que crea el trabajo figura como registrado por quien creó la serie, y su actividad va a nombre del sistema.
3. Si quien paga o alguien del reparto ya no es miembro, la ocurrencia no se crea: la serie espera, marcada con el motivo, y no se le carga nada a quien salió. No hay aviso (`RF-GAS-60` es v1): se ve en la lista de series.
4. Un presupuesto solo se fija desde el mes en curso o uno posterior; los meses pasados no se reescriben.
5. Un gasto recurrente creado con fecha pasada genera las ocurrencias intermedias como atrasadas.
6. La API admite «cada N periodos» (`every`, 1 a 99); la web solo ofrece cada semana, mes o año.
7. Pregunta 8 (presupuestos migrados): fuera; es de la migración desde killbill.

## Alcance

- **Esquema**: `expenses/0006_budgets_recurring` (`expenses_budget`, `expenses_recurring_series`, `expenses_recurring_split`; `seriesId` y `occurrenceDate` en el gasto), con sus políticas RLS sin activar.
- **Contrato** (revisión 15, aditivo): `budgets.list`, `.set`, `.remove`; `recurring.list`, `.get`, `.end`; `recurrence` en el alta y la edición de un gasto.
- **Núcleo**: `forEachHousehold` en `@/core/jobs`.
- **Servidor**: servicios de presupuestos y series, y el trabajo `expenses.recurring.materialize` (cada hora).
- **Web**: `/expenses/budgets` (selector de mes, barra y semáforo), `/expenses/recurring`, «Repetir» en el formulario del gasto.

## Fuera de alcance

- Consumo por miembro y avisos de umbral (`RF-GAS-50`), pausa, reanudación, fecha de fin y edición de series (`RF-GAS-52`), el aviso de serie fallida (`RF-GAS-60`) y el calendario: v1.
- La aplicación.

## Tareas

- [x] Dominio con pruebas: `recurring.ts` (fechas desde el ancla) y `budgets.ts` (reglas por meses, semáforo).
- [x] Migración `expenses/0006` y tipos de la base de datos.
- [x] Contrato, revisión 15 y `openapi.json`.
- [x] `forEachHousehold` y decisión `0012`.
- [x] Servicios, trabajo de materialización y borrado de categorías.
- [x] *Hooks* `useBudgets`, `useSetBudget`, `useRemoveBudget`, `useRecurringSeries` y `useEndRecurringSeries`.
- [x] Web y textos en `es`.
- [x] Pruebas de integración y de extremo a extremo.
- [x] Documentación: especificación, `AGENTS.md`, `CHANGELOG.md`, `CHANGES.md` y `README.md` del módulo.

## Verificación

- Pruebas que citan cada `RF-GAS-nn`: dominio (`packages/modules/expenses/src/domain/recurring.test.ts`, `budgets.test.ts`), integración (`apps/server/src/expenses-budgets-recurring.int.test.ts`; batería de aislamiento de `households.int.test.ts`) y web (`apps/web/e2e/expenses/budgets-recurring.spec.ts`, escritorio y móvil).
- La materialización se prueba hogar a hogar con el reloj inyectado y con el manejador real del trabajo; lo que no se ha ejecutado es el disparo por el cron de pg-boss.
- `pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e`.

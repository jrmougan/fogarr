# Gastos: «Terminar y crear otra igual» para corregir una serie recurrente (D9)

- **Estado:** aplicado

## Por qué

Una serie recurrente con un dato erróneo (importe, pagador, reparto) solo se podía terminar:
había que volver a teclear la serie entera y, si el gasto nuevo se fechaba en el periodo en
curso, ese periodo quedaba con dos gastos (calc-7 del informe de Gastos). El usuario aceptó
la decisión D9: «Terminar y crear otra igual» en los clientes y editar la serie, en v1
(RF-GAS-52).

## RF afectados

- `RF-GAS-51`: nuevo CA12 («Terminar y crear otra igual»); se edita en `docs/spec/02-gastos.md`.
- `RF-GAS-52`: sigue siendo v1; su texto dice ahora que la lista de series ofrece también la
  sustitución y que la edición del contenido sigue pendiente.

## Alcance

- **Dominio** (`packages/modules/expenses/src/domain`): `recreateDraft` precarga el borrador
  (contenido, reparto, regla y como primera fecha la próxima pendiente, `nextRunDate`, que es
  la primera que la serie NO ha creado); quita del reparto a quien ya no es miembro y propone
  como pagador a quien abre el formulario si el de la serie salió. `recreateStartBounds` fija
  las fechas admitidas (desde `nextRunDate` hasta un año después de esa fecha o de hoy).
  `checkExpenseDraft` admite `dateBounds` (`INVALID_START_DATE`). `recurringRecreateInput`
  construye la entrada.
- **Contrato** (revisión 26): `expenses.recurring.recreate`,
  `POST …/expenses/recurring/{seriesId}/recreate` → 201 `{ ended, created }`. Errores nuevos:
  422 `INVALID_START_DATE`, 409 `SERIES_ENDED`.
- **Servidor**: termina la serie y crea la nueva en UNA transacción que bloquea la fila de la
  serie (`FOR UPDATE`) antes de leer `nextRunDate`; el trabajo reclama cada ocurrencia con una
  actualización condicional sobre esa misma fila, así que la fecha pendiente la crea una serie
  o la otra, nunca las dos. La nueva no crea gasto al nacer (`startDate = nextRunDate =`
  primera fecha): la primera ocurrencia la crea el trabajo. `createSeriesFromExpense` comparte
  con ella la inserción (`insertSeries`).
- **Día de anclaje** (añadido en la revisión del PR): si la nueva conserva la periodicidad y
  empieza en una fecha que la antigua tenía programada, hereda su `anchorDay`
  (`replacementAnchorDay`), y `occurrenceDate` lleva cada fecha a ese día (recortado a fin de
  mes). Sin esto, una serie del 31 sustituida desde su fecha de febrero pasaba a ser del 28
  para siempre (anexo A.7). En las series que no son sustitutas `anchorDay` es el día de
  `startDate`, así que sus fechas no cambian. El trabajo lee ya `anchorDay`.
- **Web**: botón «Terminar y crear otra igual» en `/expenses/recurring` y enlace en el detalle
  de un gasto con serie viva; pantalla `/expenses/recurring/{id}/recreate` con el formulario
  de alta en modo sustitución («Primera fecha», sin ticket, «Terminar y crear la nueva»).
  Cancelar no cambia nada. Los avisos de fallo de una serie remiten a la acción.
- **Aplicación**: nada. No tiene pantalla de series (son `solo web`, §6 de la especificación).

## Fuera de alcance

- Editar una serie viva, pausar, reanudar y fecha de fin (RF-GAS-52, v1).
- Corregir las ocurrencias ya creadas: se editan una a una como cualquier gasto.
- Pantalla de series en la aplicación.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **La serie se termina al guardar, no al abrir el formulario.** El encargo decía «termina la
   serie y abre el formulario»; se hace en una sola transacción al guardar para que cancelar
   no deje la serie terminada sin sustituta y para que la próxima fecha pendiente se lea con
   la serie bloqueada.
2. **La serie nueva no crea gasto al nacer.** Un gasto no puede fecharse a más de un día vista
   (RF-GAS-02 CA3) y la próxima fecha pendiente suele estar a semanas; la serie empieza en esa
   fecha y el trabajo crea la ocurrencia cuando llega (si ya ha pasado, en su siguiente pasada).
3. **Margen de la primera fecha**: desde la próxima pendiente hasta un año después de esa fecha
   o de hoy (`MAX_RECREATE_START_YEARS`).
4. **Sin lista de participantes**, la nueva es «todos» con la estrategia predeterminada del
   hogar (como un alta recurrente sin reparto), aunque la antigua fuese «todos» con otra
   estrategia.
5. **Exige además `expenses.expense.create`**, como un alta recurrente.

## Tareas

- [x] Dominio con pruebas (`recurring-draft.ts`, `recurring.ts`, `expense-draft.ts`).
- [x] Contrato, `API_REVISION` 26, `CHANGES.md` y `openapi.json`.
- [x] Servicio y ruta; pruebas de integración.
- [x] *Hooks* (`useRecurringSeriesItem`, `useRecreateRecurringSeries`).
- [x] Web: lista, detalle del gasto y pantalla de sustitución; e2e.
- [x] `docs/spec/02-gastos.md` (RF-GAS-51 CA12, RF-GAS-52, API y rutas) y `AGENTS.md`.

## Verificación

- `packages/modules/expenses/src/domain/recurring-draft.test.ts` (`RF-GAS-51 CA12: …`).
- `apps/server/src/expenses-budgets-recurring.int.test.ts`: sustitución sin duplicar fechas,
  serie atascada, límites y errores, doble pulsación y carrera con el trabajo.
- `apps/web/e2e/expenses/budgets-recurring.spec.ts` (`RF-GAS-51 CA12 (web): …`).
- `pnpm check` y `pnpm build`.

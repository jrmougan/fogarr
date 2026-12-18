# `CUSTOM` recuerda lo tecleado: recalcular A → B → A vuelve al origen

- **Estado:** aplicado (PR #51)

## Por qué

En `CUSTOM`, cambiar el importe sin enviar reparto reescalaba desde las partes guardadas
(anexo A.4). Cada reescalado redondea y lo redondeado se pierde: 3,33 / 3,33 / 3,34 → 0,01 →
10,00 dejaba 0 / 0 / 10,00 a una sola persona. Las demás estrategias ya vuelven exactamente al
origen porque solo dependen de lo guardado (`inputValue` en `PERCENT` y `SHARES`). Decisión D7
del análisis de Gastos del MVP (calc-8), aceptada por el mantenedor: priorizar la consistencia
de los cálculos.

## RF afectados

- `RF-GAS-17`: cambia. `CUSTOM` reescala desde lo tecleado y lo conserva; CA4 nuevo (A → B → A
  es la identidad en todas las estrategias) y CA5 nuevo (gastos guardados sin lo tecleado). Se
  editan el requisito, el modelo de `expenses_split` y el anexo A.4 de
  `docs/spec/02-gastos.md`.

## Alcance

- **Esquema**: ninguno. `expenses_split."inputValue"` y `expenses_recurring_split."inputValue"`
  ya existen (`INTEGER`, nulos) desde `0001_init` y `0006_budgets_recurring`; solo cambia su
  contenido en `CUSTOM`. El comentario de `0001_init.sql` («nulo en el resto») queda viejo, pero
  una migración aplicada no se edita: lo normativo es `docs/spec`. No hay migración nueva ni
  cambio de `schema.ts`.
- **Dominio** (`packages/modules/expenses/src/domain/splits.ts`): `computeSplit` guarda en
  `CUSTOM` los céntimos tecleados como `inputValue`; `recalculateSplit` reescala con
  `allocate(nuevoTotal, inputValue)` y conserva `inputValue`. Como lo tecleado suma el importe
  con que se tecleó, `allocate(A, tecleado) = tecleado`: volver a A da el reparto de origen,
  partes y `inputValue` incluidos.
- **Gastos anteriores**: con algún `inputValue` nulo (o todos a cero), se reescala desde las
  partes, como antes, y esas partes quedan guardadas como lo tecleado (si sumaban 0, las partes
  iguales resultantes). El primer recálculo da lo mismo que daba; desde ahí, A → B → A vuelve.
- **Servidor**: sin cambios de código; guarda y compara `inputValue` como ya hacía. Las series
  recurrentes copian `inputValue` de las partes del gasto (salvo `ITEMIZED`), así que sus
  ocurrencias también lo traen.
- **Contrato**: sin cambio de forma; cambia el contenido de `inputValue` en las partes `CUSTOM`
  de la salida. `API_REVISION` 23 → 24, `CHANGES.md`, `openapi.json` regenerado y comentario de
  `expenseSplitSchema`.
- **Web y aplicación**: sin cambios de código. Ya envían en `CUSTOM` los céntimos tecleados y,
  al editar solo el importe, no envían reparto; su vista previa usa `recalculateExpenseSplit` con
  las partes del detalle (que traen `inputValue`), así que coincide con el servidor. El editor
  sigue abriendo `CUSTOM` con las partes actuales (lo que se ve), no con lo tecleado.

## Fuera de alcance

- El importador de killbill sigue escribiendo `inputValue: null` en las partes (CA5 lo cubre).
- Enseñar en la interfaz lo tecleado cuando difiere de la parte.

## Decisiones tomadas (conservadoras)

1. **Sin migración.** El encargo pedía una columna nueva, pero la columna ya existe con el
   nombre que usan `PERCENT` y `SHARES`; añadir otra duplicaría el dato.
2. **Sembrar lo tecleado en el primer recálculo de un gasto antiguo** en lugar de dejarlo nulo
   para siempre: el importe que resulta es idéntico al de antes y a partir de ahí se cumple la
   identidad. Confirmada el 2026-12-18 (alternativa descartada: no escribir `inputValue` en los antiguos).
3. **Al reabrir el editor de un `CUSTOM` reescalado se muestran las partes actuales**, no lo
   tecleado (que puede sumar otro importe y bloquearía «Guardar»).

## Tareas

- [x] Dominio: `computeSplit` y `recalculateSplit` en `CUSTOM`, con pruebas de propiedad
      (A → B → A y A → B → C → A) y vectores actualizados.
- [x] Prueba de #47 que documentaba la pérdida, invertida: ahora vuelve al origen.
- [x] Contrato: revisión 24, `CHANGES.md`, `openapi.json`.
- [x] Integración: PATCH 3,33 / 3,33 / 3,34 → 0,01 → 10,00 y gasto antiguo sin `inputValue`.
- [x] Web y aplicación: prueba de la vista previa al cambiar solo el importe.
- [x] `docs/spec/02-gastos.md`: RF-GAS-17, `expenses_split` y anexo A.4.

## Verificación

- `splits.test.ts`: «RF-GAS-17 (propiedades): recalcular A → B → A» y vectores de RF-GAS-17.
- `expenses.int.test.ts`: «RF-GAS-17 (CUSTOM recuerda lo tecleado)» y RF-GAS-12 con
  `inputValue`.
- `expense-form.test.tsx` de web y aplicación: «RF-GAS-17 CA4».
- `pnpm check`, `pnpm build` y `pnpm test:int` de Gastos en verde.

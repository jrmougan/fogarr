# Gastos: el formulario web sobre el dominio, importe propuesto por el OCR y recuperación del 409

- **Estado:** aplicado (PR pendiente de número)

## Por qué

El formulario web de un gasto validaba con reglas propias, distintas de las de la aplicación:
no comprobaba la fecha futura, enviaba el reparto con otras reglas, construía el ticket a mano y
desactivaba el botón sin decir por qué cuando el hogar no tenía categorías. «Usar estos datos»
(`applyScan`) y la regla de que el importe sigue a la suma de líneas (`followLines`) estaban
copiados en los dos clientes. Tras un 409 `EXPENSE_CONFLICT`, la edición web quedaba bloqueada:
la versión se fijaba al montar y no había forma de volver a cargar. En la aplicación pasaba lo
contrario: la clave del formulario era `updatedAt`, así que el `invalidateQueries` global de la
cola de escrituras podía montar otro formulario y borrar lo tecleado (informe de Gastos, §2.3 B7,
§3.5, §3.10, §3.11; PR 5 y PR 15 del plan; decisión D18 aceptada).

## RF afectados

- `RF-GAS-25`: cambia el CA2 (importe propuesto = total impreso; sin él, la suma de líneas; D18).
  Editado en `docs/spec/02-gastos.md`.
- `RF-GAS-04`: el CA5 añade lo que hacen los clientes (versión fijada al abrir y «Volver a
  cargar»). Editado en `docs/spec/02-gastos.md`.
- `RF-GAS-01`, `RF-GAS-03`, `RF-GAS-24`, `RF-GAS-27`: sin cambio de requisito; la web los aplica
  ahora con el dominio compartido.
- §7.3 (tabla de *hooks*) y §10.2: `useExpenseForm` (que nunca existió) pasa a ser
  `useExpenseDraft` y `useExpenseFormKey`.

## Alcance

- **Dominio** (`packages/modules/expenses/src/domain`): `proposedAmountFromScan`,
  `followsLinesAtStart` y `amountFollowingLines` en `receipt-draft.ts`; `fieldsFromScan` en
  `expense-draft.ts`.
- **Hooks** (`client/`): `useExpenseDraft` (campos, importe que sigue a las líneas y «Usar
  estos datos») y `useExpenseFormKey` (clave del formulario y «Volver a cargar»).
- **Web**: el formulario valida con `checkExpenseDraft`, construye la entrada con
  `expenseCreateInput` / `expenseUpdateInput` y el ticket con `receiptSubmission`; envía el
  reparto con las reglas de la aplicación (en el hogar personal, ninguno; en una edición, solo
  si se tocó), más la regla propia de las series (RF-GAS-51 CA6); señala la fecha futura en el
  campo; dice por qué no se puede guardar sin categorías; fija el gasto al abrir y, tras el 409,
  ofrece «Volver a cargar» en la edición y en la revisión del ticket.
- **Aplicación**: el mismo `useExpenseDraft`; el gasto se fija al abrir y la clave del
  formulario solo cambia con «Volver a cargar» (`useExpenseFormKey`).
- Sin cambios de contrato, de esquema ni del servidor.

## Fuera de alcance

- El alta web en dos pasos (D19, §6.1) y CE-04.
- La regla de asignados en `previewSplit` y la purga en `useSplitEditor` (B6, PR 4).
- Enviar el formulario desde un *hook* común: la web usa la mutación y la aplicación la cola de
  escrituras, así que el envío sigue en cada cliente.

## Decisiones

1. **PENDIENTE DE CONFIRMAR.** Si el total impreso COINCIDE con la suma de líneas, el importe
   sigue a la suma mientras se corrigen las líneas (como antes), y solo con un total impreso
   DISTINTO se queda fijo. Motivo: el servidor pone en `totalCents` la suma de líneas cuando el
   ticket no trae total, así que el cliente no distingue «sin total» de «total que cuadra».
   Alternativa: dejar fijo también el total que cuadra (hace falta un campo nuevo en el
   contrato para saber si el ticket traía total).
2. En el hogar personal, la web ya no envía reparto (como la aplicación): el servidor aplica el
   suyo, con el mismo resultado (todo para su dueño).
3. Una fecha a más de un día en el futuro se señala en el campo en cuanto se elige, con el texto
   de `INVALID_DATE`, y desactiva el botón (antes solo lo impedía el `max` del selector).
4. «Volver a cargar» monta un formulario nuevo: lo tecleado se pierde y hay que repetir el
   cambio, como dice el mensaje del 409 (no se fusiona con la versión nueva).

## Tareas

- [x] Dominio y pruebas (`receipt-draft.test.ts`, `expense-draft.test.ts`).
- [x] `useExpenseDraft` y `useExpenseFormKey`, con pruebas (`expense-draft-hooks.test.tsx`).
- [x] Formulario y páginas de la web, con pruebas (`expense-form.test.tsx`) y e2e de dos
  pestañas (`expense-conflict.spec.ts`).
- [x] Formulario y pantalla de la aplicación, con prueba (`expense-form.test.tsx`).
- [x] `docs/spec/02-gastos.md`: RF-GAS-25 CA2, RF-GAS-04 CA5, §7.3 y §10.2.

## Verificación

- Pruebas que citan `RF-GAS-25 CA2`, `RF-GAS-27`, `RF-GAS-24 CA2`, `RF-GAS-01 CA3`,
  `RF-GAS-03` y `RF-GAS-04 CA5` en dominio, *hooks*, formulario web, formulario de la aplicación
  y e2e.
- `pnpm check` y `pnpm build` en verde; e2e de Gastos contra el servidor compilado.

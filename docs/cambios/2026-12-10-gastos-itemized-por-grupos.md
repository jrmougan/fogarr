# Gastos: reparto por líneas por grupos de asignados y regla de asignados en el dominio

- **Estado:** aplicado

## Por qué

El reparto `ITEMIZED` hacía un `allocate` por línea y el céntimo sobrante de cada una iba siempre al primero en orden canónico: 20 líneas comunes de 1,01 € entre dos daban `[1020, 1000]`, mientras que `EQUAL` da `[1010, 1010]`. Contradecía al anexo A.3, que promete «sin ninguna línea asignada equivale a `EQUAL`», aunque su propio pseudocódigo describía el algoritmo por líneas. El mantenedor decidió (D3) agrupar por conjunto de asignados y corregir A.3.

Además, la regla «una línea solo se asigna a quien participa» (RF-GAS-26 CA4) solo existía en el servidor. Con `EQUAL`, `CUSTOM`, `PERCENT`, `SHARES` o `EXCLUSIVE`, la vista previa no avisaba. En la web, pasar a «Solo uno» respondía 422. En la aplicación, el alta encolada acababa en `FAILED` en «Pendientes».

## RF afectados

- `RF-GAS-26`: cambian el enunciado y CA4, y se añade CA6. Se edita en `docs/spec/02-gastos.md`.
- `RF-GAS-27`: cambia CA4 (cuándo la diferencia se reparte a partes iguales).
- Anexo A.3: pseudocódigo corregido.

## Alcance

- **Dominio** (`packages/modules/expenses/src/domain/receipt.ts`):
  - `itemizedBreakdown` agrupa las líneas por conjunto de asignados. Sin asignados, o con todos los participantes como asignados, la línea va al grupo común.
  - La diferencia se prorratea entre grupos en proporción a su total. Si algún grupo es negativo (un descuento asignado), se prorratea como antes entre los participantes en proporción a su subtotal; si tampoco se puede, se suma al grupo común. Después se hace un `allocate` por grupo.
  - Nuevas `assertAssigneesParticipate` y `firstForeignAssignment`, exportadas. `computeExpenseSplit` aplica la regla con todas las estrategias.
  - `checkExpenseDraft` admite `lines` y `participantIds`, que se usan cuando el reparto no se envía (edición sin tocarlo).
- **Hook** `useSplitEditor`: nueva opción `onParticipantsChange`. Se llama en cada cambio de participantes o de estrategia (también con dos cambios seguidos en el mismo manejador). Web y aplicación la conectan a `ReceiptReview.keepParticipants`.
- **Servidor**: usa la regla del dominio en lugar de su copia local. Sin cambios de contrato ni de esquema.
- **Web**: el formulario deja de purgar a mano al marcar; ahora purga también `setStrategy`.
- **Aplicación**: `onStrategy` y `onToggle` purgan a través del hook, y `checkExpenseDraft` recibe las líneas y los participantes.

## Fuera de alcance

- Recalcular los gastos ya guardados: conservan sus partes. Solo cambian si se vuelven a calcular, al editar el importe o las líneas de un gasto `ITEMIZED` (RF-GAS-17).
- El importador de killbill y los `ITEMIZED` migrados que no cuadran (B4, D4): van en su propio cambio.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **Diferencia con un grupo negativo.** `allocate` no admite pesos negativos, así que un grupo que suma < 0 (un descuento asignado) no puede ser peso. En ese caso se mantiene la regla anterior: prorrateo entre participantes en proporción a su subtotal, y a partes iguales solo si algún subtotal es negativo o la suma de líneas es ≤ 0. Ejemplo (vector «descuento asignado y diferencia»): común 10,00 €, −1,20 € de m1 e importe 9,00 € → `[389, 511]`, no `[390, 510]`.
2. **Orden de los grupos** para los empates de `allocate(diff, T)`: se comparan sus miembros uno a uno en orden canónico, y si uno contiene al otro va primero el más corto. Con grupos de una sola persona coincide con el orden de antes.
3. **`checkExpenseDraft`** da `RECEIPT_ASSIGNEE_INVALID` aunque el importe todavía no sea válido. Es un problema independiente del importe.

## Tareas

- [x] Dominio: agrupación, regla exportada y vectores nuevos en `__vectors__/itemized.json`. Propiedades: «líneas sin asignar ⇒ `EQUAL`» y «recalcular con el mismo importe es la identidad».
- [x] `previewSplit` y `checkExpenseDraft` con la regla, y sus pruebas con `EXCLUSIVE`.
- [x] Servidor sobre la regla del dominio.
- [x] `useSplitEditor` con `onParticipantsChange`. Pruebas del hook conectado a `useReceiptReview`, con un cliente de la API simulado.
- [x] Formularios de web y aplicación.
- [x] `docs/spec/02-gastos.md`: RF-GAS-26, RF-GAS-27 y anexo A.3.

## Verificación

- `pnpm check` y `pnpm build` en verde.
- Pruebas de dominio (`receipt.test.ts`, `split-draft.test.ts` y `expense-draft.test.ts`) y del hook (`apps/web/.../split-editor.test.tsx`). Todas citan `RF-GAS-26` o `RF-GAS-27`.
- Integración: `expenses-receipts.int.test.ts` contra PostgreSQL.
- e2e `receipts.spec.ts`: con las tres líneas comunes, Ana pasa de 4,76 € (redondeo por línea) a 4,75 € (`EQUAL` de 14,25 € entre tres).

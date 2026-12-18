# Asignar una línea a alguien pasa el reparto a «Por líneas»

- **Estado:** aplicado

## Por qué

En la prueba manual de la web del 2026-12-18, al asignar líneas del desglose a personas el
reparto seguía en «A partes iguales» y había que elegir «Por líneas» a mano. Si se olvidaba,
el gasto se guardaba a partes iguales sin avisar y la asignación no cambiaba ninguna parte.
El usuario pidió que el formulario cambie solo a «Por líneas». «Usar estos datos» de un ticket
ya lo hacía (§6.2); faltaba la asignación hecha a mano.

## RF afectados

- `RF-GAS-26`: CA7 nuevo. Editado en `docs/spec/02-gastos.md`.

## Alcance

- **Dominio** (`packages/modules/expenses/src/domain/receipt-draft.ts`): pura,
  `itemizesAfterAssigning(estrategia, líneas)`: `true` si alguna línea queda asignada a alguien
  y la estrategia no es `ITEMIZED`.
- **Hook** `useReceiptReview`: opción `onAssigned(líneas)`, que se llama tras tocar a alguien
  en una línea y tras «Solo yo», «Todos» y «Asignar a…».
- **Web y aplicación**: el formulario del gasto conecta `onAssigned` y, si la regla lo dice,
  marca el reparto como tocado y pasa a `ITEMIZED` (lo mismo que hace «Usar estos datos»).
  En el hogar personal no hay reparto y no cambia nada.
- **Sin cambios** de contrato, esquema ni servidor. `API_REVISION` no cambia.

## Fuera de alcance

- Volver solo a la estrategia anterior al quitar todas las asignaciones: con todas las líneas
  en «Común», «Por líneas» da lo mismo que «A partes iguales» (CA6).

## Decisiones

1. **Cuándo cambia.** Solo cuando la asignación deja alguna línea asignada a alguien. Dejar
   líneas en «Común» («Todos») no cambia la estrategia.
2. **Desde cualquier estrategia**, también `CUSTOM`, `PERCENT`, `SHARES` y `EXCLUSIVE`: con
   ellas la asignación tampoco cambiaría ninguna parte.
3. **La persona manda.** Después se puede elegir otra estrategia a mano; la siguiente
   asignación vuelve a pasar a «Por líneas».

## Tareas

- [x] Dominio con prueba (`receipt-draft.test.ts`, RF-GAS-26 CA7).
- [x] Hook con la opción `onAssigned`.
- [x] Web: formulario y prueba (`expense-form.test.tsx`).
- [x] Aplicación: formulario y prueba (`expense-form.test.tsx`, con «Solo yo»).
- [x] `docs/spec/02-gastos.md`: RF-GAS-26 CA7.

## Verificación

- Pruebas que citan `RF-GAS-26 CA7` en el dominio y en los dos formularios.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.

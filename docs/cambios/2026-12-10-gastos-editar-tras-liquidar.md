# Rastro y aviso al editar o borrar un gasto anterior a una liquidación

- **Estado:** aplicado

## Por qué

Editar o borrar un gasto reescribe su asiento (RF-GAS-34 CA3). Si el gasto ya estaba cubierto
por un pago confirmado, el saldo «liquidado» se mueve sin aviso y la actividad no dice a quién
afecta: con la misma estrategia, el cambio de las partes ni siquiera aparecía. El mantenedor
aceptó el 2026-12-10 la opción recomendada (decisión D1 del informe de Gastos para el MVP):
anotar el delta por miembro en la actividad y avisar en la interfaz. El libro de solo inserción
queda para más adelante.

## RF afectados

- `RF-GAS-34`: CA6 nuevo (rastro del saldo por miembro en la actividad); se edita en
  `docs/spec/02-gastos.md` en este cambio.
- `RF-GAS-04`: CA6 nuevo (aviso al editar).
- `RF-GAS-05`: CA5 nuevo (aviso al borrar).

## Alcance

- **Dominio**: `ledgerContributionChange(antes, después | null)` en `domain/ledger.ts`:
  para cada miembro cuya aportación al saldo cambia, `{ from, to }` en céntimos (delta
  `to − from`; borrar lleva todo a 0). Puro, con pruebas y una propiedad.
- **Servidor**: `updateExpense` y `removeExpense` anotan `changes.balanceByMember` en la
  actividad de `expenses.expense.updated` y `expenses.expense.deleted`. Solo ids de miembro y
  céntimos; nada al registro. El esquema del evento no cambia.
- **Contrato** (revisión 22, aditivo): el detalle del gasto trae `affectsSettledBalance`,
  calculado en el servicio y solo con `expenses.settlement.read`.
- **Web**: aviso en `/expenses/{id}/edit`, en la revisión del ticket y en la confirmación de
  «Eliminar».
- **Aplicación**: el mismo aviso en la edición, la revisión y el diálogo de borrar. Con un
  servidor anterior el campo no llega y no se avisa.

## Fuera de alcance

- Libro de solo inserción con asientos inversos (`expense:<id>:rev<n>`): una propuesta
  posterior (opción 21 del plan del informe). Hasta entonces el asiento se reemplaza.
- Pintar `balanceByMember` en la actividad: ninguna interfaz muestra hoy `changes`.
- Impedir la edición o pedir confirmación adicional: solo se avisa.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **Qué liquidación cuenta.** Una `CONFIRMED` en la que pague o cobre ALGUNO de los afectados
   (quien pagó o quien tiene parte en el gasto guardado), no solo una entre dos de ellos: un
   pago con un tercero también dejó a cero un saldo que este gasto movía. Es la opción que más
   avisa. Las `PENDING`, `REJECTED`, `CANCELLED` y `VOIDED` no cuentan.
2. **Qué es «anterior».** El gasto es anterior si la liquidación se confirmó después de
   registrarlo (`resolvedAt > createdAt`) o si su fecha es POSTERIOR a la del gasto. Con la
   misma fecha y registrado después del pago, no avisa (ese pago no lo tenía en cuenta).
3. **Afectados según lo guardado.** Se calcula con el gasto tal como está en el servidor; si
   la edición añade un participante nuevo, su liquidación no cuenta para el aviso.
4. **Forma del rastro.** `balanceByMember: { from: {memberId: céntimos}, to: {…} }` con la
   aportación del gasto, en lugar de un único mapa de deltas, para respetar la forma
   `{ from, to }` de `changes`.

## Tareas

- [x] Dominio: `ledgerContributionChange` y pruebas (`ledger.test.ts`, RF-GAS-34 CA6).
- [x] Contrato: `affectsSettledBalance` (`@since 22`), `API_REVISION` 22, `CHANGES.md`,
      `openapi.json`.
- [x] Servidor: rastro en editar y borrar; `affectsSettledBalance` en el detalle.
- [x] Web y aplicación: avisos.
- [x] `docs/spec/02-gastos.md` y `AGENTS.md`.

## Verificación

- `expenses-settlements.int.test.ts`: «RF-GAS-34 CA6: …» y «RF-GAS-04 CA6, RF-GAS-05 CA5: …»
  (pendiente, confirmada, terceros, fecha anterior, anulación).
- `pnpm check` y `pnpm build` en verde.
- Manual: no se han abierto las pantallas en un navegador ni en un simulador.

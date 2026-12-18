# Importador de killbill: ITEMIZED que no cuadra y ids de los adjuntos

- **Estado:** aplicado

## Por qué

El importador etiquetaba `ITEMIZED` todo gasto con alguna línea asignada (07 §4.5, regla 2)
sin comprobar sus partes. `RF-GAS-17` recalcula un gasto `ITEMIZED` desde sus líneas en
cuanto cambia su importe: si killbill repartió con otra regla, la primera edición movía
saldos que nadie había tocado (400 / 1000 pasaba a 350 / 1050 por cambiar un céntimo), y si
una línea estaba asignada a quien no tenía parte, cualquier recálculo respondía 422
(bloqueante B4 del análisis del MVP de Gastos). Además, el identificador previsto para el
adjunto de un ticket migrado, `kb_<uuid>_<householdId>`, llegaba a 67 caracteres y el contrato
admite 64 (B5): descargar el ticket o `setReceipt` con `replacesAttachmentId` darían 422.

Decisiones del usuario aplicadas: **D4** (los `ITEMIZED` que no cuadran pasan a `CUSTOM` con
el aviso `A-ITEMIZED-AS-CUSTOM`) y **D5** (se acorta el id migrado a `kb_` + hash; el contrato
no cambia).

## RF afectados

- `RF-GAS-59`: se añade el CA4 (un gasto migrado se edita sin mover saldos inesperadamente y
  sus identificadores caben en el contrato); anexo C (`07-migracion-desde-killbill.md`) §3.1,
  §4.5 (regla 2), §4.7, §8.5, §8.6, §8.7 y §11 (supuesto 2) cambian en este mismo cambio.

## Alcance

- **Plan** (`apps/server/scripts/import-killbill/plan.ts`): la regla 2 deja `ITEMIZED` como
  candidata; al final del plan, con el orden canónico de destino ya definitivo (`joinedAt`,
  `id`; los sintéticos fijan ahí su `joinedAt`), `confirmItemized` ejecuta
  `recalculateExpenseSplit` del dominio (lo mismo que hará el servidor al editar) y compara
  con las partes de origen. Si no son idénticas, o el dominio rechaza el desglose, el gasto
  queda `CUSTOM`, conserva líneas y asignados y se anota `A-ITEMIZED-AS-CUSTOM` con las dos
  series de partes. `A-STRATEGY-CHANGED` se calcula después, con la etiqueta final.
- **Asignados sin parte** (4.7): una línea asignada a un miembro sin parte en el gasto se
  migra sin asignado, con `A-LINE-ASSIGNEE` y el motivo.
- **Adjuntos** (`files.ts`): `receiptAttachmentId(fichero, hogar)` = `kb_` + 40 hex de
  `sha256("<hogar>/<fichero>")` (43 caracteres siempre, determinista). El plan lo anota en
  cada ticket (`info.receipts[].attachmentId`) para la fase 6.
- **Paquete de Gastos**: exporta `./domain/__vectors__/*.json` para que el importador use los
  vectores como oráculo.

## Fuera de alcance

- La copia de los tickets (fase 6, pasos 4 a 6) y V-6: siguen aplazadas (07 §8.7).
- Recalcular partes: la migración sigue sin tocar ningún importe; solo cambia la etiqueta.
- Contrastar con datos reales cuántos gastos pasan a `CUSTOM`: lo dirá el ensayo (`--dry-run`).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Un `ITEMIZED` que no cuadra pasa a `CUSTOM` aunque sus partes coincidan con un reparto a
   partes iguales (no se aplican las reglas 3 a 5): es lo que dice D4 y conserva el desglose
   como información, no como regla de recálculo.
2. Una línea asignada a quien no tiene parte en el gasto pierde el asignado (aviso
   `A-LINE-ASSIGNEE`): se pierde un dato de asignación, no contable, a cambio de que el gasto
   sea editable. La alternativa (crear una parte de 0 €) cambiaría las partes de origen.
3. El hash del id de adjunto usa 160 bits (40 hex): holgado frente a colisiones y a los 64
   caracteres del contrato.

## Tareas

- [x] `confirmItemized` y la etiqueta final en el plan; `A-ITEMIZED-AS-CUSTOM`.
- [x] Asignados sin parte → `A-LINE-ASSIGNEE` (4.7).
- [x] `receiptAttachmentId` y su uso en el plan.
- [x] Pruebas unitarias del plan con los vectores `itemized.json` (reparto y `lineTotals`).
- [x] Prueba de integración: editar el importe de un ticket migrado (`CUSTOM` e `ITEMIZED`).
- [x] `07-migracion-desde-killbill.md`, `02-gastos.md` (RF-GAS-59 CA4) y `AGENTS.md`.

## Verificación

- `import-killbill.test.ts`: pruebas `RF-GAS-59 CA4: …` (plan, oráculo de vectores, asignados
  sin parte, `confirmItemized`, longitud real del id del adjunto contra `receiptSetInputSchema`).
- `import-killbill.int.test.ts`: `RF-GAS-59 CA4: editar el importe de un ticket migrado…`
  (necesita `FOGARR_TEST_KILLBILL_MYSQL_URL`).
- `pnpm check` y `pnpm build` en verde.

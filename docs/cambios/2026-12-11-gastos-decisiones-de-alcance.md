# Gastos: céntimo sobrante, sufijo `|n`, vista personal, alta en una página y tabla de CE-06

- **Estado:** aplicado (PR pendiente de número)

## Por qué

El análisis del MVP de Gastos dejó cuatro decisiones de alcance que el mantenedor aceptó el
2026-12-11 (D6, D11, D15 y D19) y que la especificación aún no recogía, o recogía al revés: el
céntimo sobrante no rotaba y el sesgo no estaba escrito; el sufijo `|n` de la huella rompe en
silencio la compatibilidad con killbill en las filas idénticas; la pérdida de las lentes
«Todo / Común / Personal» no figuraba en el anexo B; y §6.1 describía un alta en dos pasos
que nunca se construyó. Además, la tabla de correspondencia de pruebas de CE-06 existía sin
que nadie la enlazara.

## RF afectados

- `RF-GAS-16`: nuevo CA4 que documenta el sesgo acotado del desempate por orden canónico y
  por qué se mantiene (D6). Sin cambio de comportamiento. Anexo A.1, una frase.
- `RF-GAS-53`: CA4 recoge el sufijo `|n` como incompatibilidad conocida con killbill y el
  aviso de filas idénticas en la vista previa de la web (D11). Cambia la interfaz (aviso
  nuevo), no la importación.
- Ningún requisito por D15: fila nueva en el anexo B (`D`, pérdida aceptada).
- Ningún requisito por D19: §6.1, la tabla de rutas de §6 y el paso 4 de §6.2 describen el
  alta de una sola página ya implementada; CE-04 (`00-vision-y-alcance.md`) dice sobre qué
  página se mide.

## Alcance

- Dominio: `repeatedBankRowLines` en `packages/modules/expenses/src/domain/bank-csv.ts`, con
  la misma clave que la huella (`fingerprintKey`, compartida con `importFingerprintSources`).
- Web: la vista previa de `/expenses/import` marca cada fila idéntica a otra del fichero y
  dice cuántas hay (`import-repeated-count`, `data-repeated`); no las desmarca. Textos en
  `es.json` (`expenses.import.repeated`, `expenses.import.repeatedRow`).
- Documentación: `docs/spec/02-gastos.md` (RF-GAS-16, RF-GAS-53, §6, §6.1, §6.2, §10.2
  punto 1, anexos A y B) y `docs/spec/00-vision-y-alcance.md` (CE-04 y CE-06, enlace a
  `docs/killbill/correspondencia-pruebas.md`).

## Fuera de alcance

- Cambiar el desempate del céntimo (rotarlo) o el formato de la huella: ambos son contrato.
- Vista «Mis gastos» entre hogares: sin fecha, sería un requisito nuevo.
- Teclado numérico propio en el alta: no se construye; se usa el del sistema.
- La aplicación no tiene importación de CSV (es «solo web»), así que no lleva el aviso.

## Tareas

- [x] `repeatedBankRowLines` con pruebas `RF-GAS-53 CA4` en `bank-csv.test.ts`.
- [x] Prueba `RF-GAS-16 CA4` en `splits.test.ts`: el desempate no rota y el sesgo acumulado
      es menor que un céntimo por gasto.
- [x] Aviso en la vista previa de la importación web.
- [x] `docs/spec` y enlaces de CE-06.

## Verificación

- `pnpm check` y `pnpm build` en verde; `pnpm spec:check` sin errores.
- Pruebas de dominio citadas arriba.

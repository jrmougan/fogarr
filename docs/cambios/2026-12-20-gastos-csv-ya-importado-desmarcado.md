# Las filas «Ya importado» del CSV salen desmarcadas

- **Estado:** aplicado

## Por qué

En la prueba manual de la web del 2026-12-18, al volver a importar un extracto las filas que
la vista previa marcaba «Ya importado» salían marcadas y contaban en «N de M a importar» y en
el botón «Importar N gastos». El servidor las salta siempre (RF-GAS-53 CA2), así que el
contador prometía gastos que no se iban a crear y el resultado decía «0 añadidos · N
omitidos». El usuario eligió la opción conservadora: que no cuenten.

## RF afectados

- `RF-GAS-53` CA2: las filas «Ya importado» salen desmarcadas, sin casilla activa y fuera del
  contador. Editado en `docs/spec/02-gastos.md`.

## Alcance

- **Web** (`apps/web/src/modules/expenses/pages/import-page.tsx`): una fila con estado
  `IMPORTED` en la vista previa no entra en la selección, su casilla sale desmarcada y
  desactivada, «Marcar todas» no la incluye y un aviso dice cuántas hay («N filas ya están
  importadas: no se volverán a importar»). Si todas lo están, «Importar» queda desactivado.
- **Textos**: `expenses.import.importedBefore` en `es`.
- **Sin cambios** de contrato, esquema ni servidor (el servidor ya las saltaba). `API_REVISION`
  no cambia. La aplicación no importa CSV.

## Fuera de alcance

- Volver a importar a la fuerza una fila «Ya importado»: duplicaría un gasto que existe.

## Decisiones

1. **Desactivada, no solo desmarcada.** Marcarla no serviría de nada (el servidor la salta),
   así que la casilla no se puede marcar. «Borrado antes» sigue igual: se puede marcar a mano.
2. **Hasta que llega la vista previa** del servidor, las filas siguen marcadas como antes: el
   servidor salta igualmente lo ya importado.

## Tareas

- [x] Web: selección, casilla, aviso y texto.
- [x] e2e (`csv-analytics.spec.ts`): reimportar deja «0 de 4 a importar» con el botón
  desactivado; la fila «Ya importado» sale desmarcada y desactivada; reincluir una borrada da
  «1 añadido · 0 omitidos».
- [x] `docs/spec/02-gastos.md`: RF-GAS-53 CA2.

## Verificación

- `pnpm check`, `pnpm build` y `pnpm test:e2e` (`expenses/csv-analytics.spec.ts`) en verde.

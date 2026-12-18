# Lápida al borrar un gasto importado

- **Estado:** aplicado

## Por qué

Borrar un gasto que vino de un CSV bancario no dejaba rastro de su huella: al reimportar el
mismo extracto (lo normal, porque los extractos se solapan), el gasto borrado volvía a
aparecer y había que borrarlo de nuevo cada vez. El usuario aceptó la decisión D10 del
análisis de Gastos: el borrado escribe una lápida y la vista previa permite volver a incluir
la fila de forma explícita.

## RF afectados

- `RF-GAS-05`: criterio nuevo CA6 (el borrado de un gasto con huella escribe su lápida
  `DELETED`); editado en `docs/spec/02-gastos.md`.
- `RF-GAS-53`: CA2 ampliado (lápidas `MOVED` y `DELETED`, vista previa con estado por fila,
  inclusión explícita con `includeDeleted`, limitación de las filas idénticas); editado en el
  mismo documento, junto con el apartado 4.2 (`reason`) y la tabla de la API.
- `07-migracion-desde-killbill.md` §4.5: las lápidas que escribe la migración son `MOVED`.

## Alcance

- **Esquema**: `expenses/0011_import_tombstone_reason.sql` añade `reason` (`MOVED` |
  `DELETED`, por defecto `MOVED`, con su CHECK) a `expenses_import_tombstone`. Las lápidas que
  ya existen son todas de la migración: quedan `MOVED`. `schema.ts` regenerado.
- **Contrato** (aditivo, API revisión 25): procedimiento nuevo `expenses.imports.preview`
  (`POST E/imports/preview`, `expenses.import.run`) → un estado por fila (`NEW`, `IMPORTED`,
  `DELETED`, `INVALID`); en `imports.create`, `rows[].includeDeleted?` en la entrada y
  `reincluded` en la salida. El evento `expenses.import.completed` no cambia.
- **Servidor**: `removeExpense` escribe la lápida en la misma transacción que el borrado
  (`ON CONFLICT DO NOTHING`). `previewImport` calcula las huellas con la misma función que la
  importación y no escribe nada (límite propio: 60 cada 10 minutos por usuario). En
  `importExpenses`, una fila `DELETED` con `includeDeleted` borra su lápida (con bloqueo de
  fila: solo vuelve lo que de verdad se borró) y se crea con la misma huella; un gasto vivo o
  una lápida `MOVED` siguen saltándose aunque la fila traiga la marca.
- **Web**: la vista previa de `/expenses/import` pide `imports.preview` al cambiar el fichero
  o el mapeo, marca «Ya importado» y «Borrado antes», deja estas últimas desmarcadas (también
  tras «Marcar todas») y solo envía `includeDeleted` en las que se marcan a mano. El
  resultado dice cuántos gastos borrados han vuelto.
- **Documentación**: `docs/spec/02-gastos.md`, `07-migracion-desde-killbill.md`,
  `packages/api/CHANGES.md`, README del módulo y `AGENTS.md`.

## Fuera de alcance

- La aplicación móvil: no importa CSV.
- Una pantalla para ver o vaciar las lápidas; caducidad de las lápidas.
- «Pasar a compartido» (RF-GAS-08, v1), que escribirá lápidas `MOVED`.
- Restaurar el gasto borrado tal como era: lo que vuelve es la fila del extracto (decisión 2).
- Corregir la numeración `|n` de las filas idénticas (D11 del análisis): se documenta.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Las filas «Borrado antes» salen desmarcadas y «Marcar todas» no las incluye: solo entran
   marcándolas una a una. Alternativa: marcarlas por defecto con un aviso.
2. Volver a incluir crea un gasto NUEVO con los datos de la fila (paga quien importa, reparto
   predeterminado, categoría de la vista previa), no recupera el gasto borrado con sus
   ediciones (reparto, notas, etiquetas, ticket): el borrado es definitivo (RF-GAS-05).
3. Una lápida `MOVED` (gasto que está en otro hogar) no se puede volver a incluir: la vista
   previa la enseña como «Ya importado».
4. La vista previa exige el hogar activo (409 `HOUSEHOLD_NOT_WRITABLE`, como la importación)
   y tiene un límite propio de 60 peticiones cada 10 minutos por usuario.
5. Las lápidas no caducan.

## Tareas

- [x] Migración `0011_import_tombstone_reason.sql` y `pnpm db:types`.
- [x] Contrato: `imports.preview`, `includeDeleted`, `reincluded`; `API_REVISION = 25`,
  `CHANGES.md`, `openapi.json`.
- [x] Servidor: lápida en `removeExpense`, `previewImport`, inclusión explícita.
- [x] *Hook* `usePreviewImport` y vista previa de la web.
- [x] Pruebas de integración y e2e.
- [x] Especificación, README del módulo y `AGENTS.md`.

## Verificación

- `apps/server/src/expenses-csv-analytics.int.test.ts`: «RF-GAS-05 CA6, RF-GAS-53 CA2:
  borrar un gasto importado escribe su lápida y reimportar…», «RF-GAS-53 CA2: la vista
  previa marca cada fila…» y «RF-GAS-53 CA2: una fila borrada antes solo vuelve si se
  incluye de forma explícita…».
- `apps/web/e2e/expenses/csv-analytics.spec.ts`: paso que borra un gasto importado,
  reimporta el extracto, ve «Borrado antes» y lo vuelve a incluir.
- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.

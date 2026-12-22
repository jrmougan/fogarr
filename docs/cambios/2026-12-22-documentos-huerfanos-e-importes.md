# Borrar un registro se lleva sus documentos, y su importe no se queda atrás

- **Estado:** aplicado (PR #94)

## Por qué

- Ocho registros de Vehículos, tres de Mantenimiento y los gastos se borraban sin sus documentos del
  archivador: seguían ahí, legibles y avisando de su caducidad, sin ficha a la que volver.
- Si un gasto enlazado se editaba con el módulo de origen desactivado, el registro conservaba el
  importe antiguo para siempre: el bus descarta esa entrega.

## RF afectados

- `RF-GAS-05`: CA7 nuevo (los documentos del gasto).
- `RF-NUC-167` (e): también los registros que se van en cascada.
- `RF-NUC-128`: el importe, con el módulo de origen desactivado o retirado.

## Alcance

- **Documentos**: todos esos borrados llaman a `removeDocumentsFor`, al final: después de bloquear las
  filas del módulo y sus costes. Una prueba recorre las entidades de los descriptores que admiten
  documentos y falla si una no tiene su caso.
- **Gastos**: borrar un gasto borra sus documentos, también desde el registro, el vehículo o el
  contrato del que procede. Las series y la importación no borran gastos. El fichero sigue el
  borrado de siempre, con su purga.
- **Contrato** (revisión 41, aditivo): `documentCount` en un gasto y en el enlace de un coste;
  `expenseDocumentCount` en la ficha de un vehículo y de un contrato.
- **Web**: cada confirmación que puede borrar un gasto dice cuántos documentos se irían con él.
- **Costes**: cada módulo declara dónde guarda su importe (`providers.costCopies`) y el núcleo lo
  iguala con el coste al recibir el evento, al reactivar el módulo y cada día (`core.costs.sync`,
  para un módulo retirado que vuelve). Repara también los desajustes que ya existan.

## Decisiones (PENDIENTES DE CONFIRMAR por el usuario)

1. **Los documentos de un gasto se borran con él**, con aviso previo. No se convierten en documentos
   generales: los vería quien no tiene acceso a Gastos.
2. **El aviso dice cuántos son, nunca sus títulos**, y los cuenta aunque quien borra no pueda leerlos.
3. **Borrar un gasto no exige permiso para borrar documentos**, igual que en los demás módulos.
4. **Al volver un módulo retirado**, los importes se igualan como mucho un día después; los
   de un hogar archivado, al reabrirse.

## Documentos huérfanos que ya existan (propuesta, sin aplicar)

Este cambio no los borra ni los modifica: pueden ser la única copia de un papel. Se propone:

1. Una orden de solo lectura, `fogarr documents orphans`, que diga por hogar cuántos hay, su tipo de
   entidad y su identificador, sin títulos.
2. Con ese dato, que una persona decida cada uno en la web: conservarlo como documento general o
   borrarlo, con descarga previa. Solo quien ya puede leerlo.
3. Nunca un borrado automático ni una migración que los toque.

## Fuera de alcance

- La aplicación: no enseña el aviso al borrar un gasto (los campos ya llegan).
- Mascotas: al construir sus costes declara `providers.costCopies` y se quita de `NOT_BUILT` en
  `costs-copies.int.test.ts` y `documents-subjects.int.test.ts`.
- La fecha del registro no sigue a la del gasto: es un dato propio del módulo.

## Tareas

- [x] Borrados de Vehículos, Mantenimiento y Gastos.
- [x] `documentCount`, `expenseDocumentCount` y avisos en la web.
- [x] `providers.costCopies`, reactivación y `core.costs.sync`.
- [x] Pruebas que recorren los descriptores.
- [x] `docs/spec`, arquitectura y `AGENTS.md`.

## Verificación

- `documents-subjects.int.test.ts` (12 casos fallaban antes) y `costs-copies.int.test.ts`.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e afectados.

# «Imputar a»: asociar un gasto ya creado a una entidad de un módulo

- **Estado:** aplicado (PR #89)

## Por qué

Hoy un coste solo nace en el módulo y acaba en Gastos. El camino que ya se usa es el contrario: se
fotografía el ticket en Gastos y, después, se quiere saber que era de la caldera, del coche o del
gato. Decidido el 2026-12-21 (VE-2): se imputa desde el detalle del gasto, con **un** mecanismo en
el servicio de costes del núcleo, común a Mantenimiento, Vehículos y Mascotas.

## RF afectados

- `RF-NUC-174`: nuevo; todas las reglas. `RF-NUC-145`: tres herramientas MCP.
- `RF-NUC-128`: vale igual para un coste imputado, salvo que este se borra con su gasto.
- `RF-GAS-06`, `RF-GAS-07` y §8.1: «Imputado a», filtro por origen y `claim` del puerto.
- `RF-MAN-02`, `RF-MAN-06`, `RF-MAN-12` y `RF-MAN-42`: fichas, borrado e informe.
- `RF-MAS-116` y `VE-2`: resueltas; Mascotas la hereda al construirse.

## Alcance

- **Modelo, sin migración**: un `core_cost` cuyo ORIGEN es el propio gasto (`expenses`, `expense`,
  id) y cuyo sujeto es la entidad. El módulo no crea ningún registro. El índice único del origen
  impide dos imputaciones; la reserva `0021` no se usa.
- **Contrato** (API revisión 38): `costs.targets`, `costs.allocate`, `costs.deallocate`,
  `costs.list?sourceModule`, `Expense.allocation` y `allocatedCents` en el informe.
- **Descriptor**: `EntityDef.costAllocationPermission` y `providers.costTargets` (buscador). Al
  borrar una entidad que lo declare, el módulo llama a `removeAllocationsFor`.
- **Concurrencia**: clave del gasto → gasto → hogar → clave del destino → coste. `expectedSubject`
  evita pisar el cambio de otra persona; repetir no hace nada.
- **Servidor**: Mantenimiento (viviendas y elementos), actividad, exportación y MCP.
- **Web**: «Imputar a…», «Cambiar» y «Quitar» en el gasto; aviso al borrarlo; «Gastos imputados» en la
  vivienda, en el elemento y en el informe.

## Decisiones confirmadas (2026-12-22)

El usuario revisó el PR y cambió la 1 (antes, solo elementos) y la 4 (antes, el coste se quedaba en el
elemento «sin gasto»).

1. En Mantenimiento se imputa a una **vivienda** o a un **elemento** del inventario, no a contratos.
   Ni las viviendas archivadas, ni sus elementos, ni los elementos retirados se ofrecen.
2. Hacen falta poder editar el gasto y registrar trabajos y ver costes en el destino; lo mismo para
   quitarlo. Con el hogar saldando cuentas o archivado no se imputa ni se quita.
3. Quien ve los costes del destino ve concepto, importe, fecha y pagador del gasto, aunque no tenga
   Gastos. El ticket, no.
4. Al borrar el gasto, su coste **desaparece** del destino, aunque el módulo esté desactivado, y la
   web avisa antes. Un coste registrado desde el módulo sigue quedando sin gasto (`DETACHED`).
5. Los gastos imputados suman en el informe y en lo gastado en el elemento, y no impiden borrar la
   vivienda ni el elemento.
6. Un gasto que ya viene de un registro de un módulo no se imputa a otra cosa.
7. El filtro «Origen» de Gastos pasa a llamarse «Vinculado a»: incluye los que vienen de un módulo y
   los que se le han imputado.
8. La actividad cuelga del gasto y nombra el módulo, no la entidad, que puede no verla quien la lee.

9. **Aviso de posible duplicado** (añadido el 2026-12-22, `RF-NUC-174` CA11): si el destino ya tiene un
   registro propio con el mismo importe a tres días o menos, la web avisa y deja seguir.

## Fuera de alcance

- **Repartir un gasto entre varias entidades.**
- Imputar en bloque, en el alta o en las ocurrencias futuras de una serie.
- Crear un registro del módulo desde el gasto (un repostaje, RF-VEH-45; un elemento, RF-MAN-60).
- Relanzar el importador de killbill sobre un gasto importado y ya imputado: reescribe el gasto sin
  avisar al núcleo, así que el coste conserva los valores anteriores hasta la próxima edición.
- La aplicación: fila «Imputado a», selector, aviso al borrar y «Gastos imputados». Los *hooks* existen
  (`useCostTargets`, `useAllocateExpense`, `useDeallocateExpense`, `useCosts`).
- Vehículos y Mascotas: cada uno declara el permiso y el buscador, y suelta los gastos al borrar.

## Tareas

- [x] Kernel, contrato y revisión de API
- [x] Servicio de costes, puerto de Gastos y Mantenimiento
- [x] Actividad, exportación, filtro por origen y MCP
- [x] *Hooks* y web
- [x] Especificación, arquitectura y `AGENTS.md`

## Verificación

- `apps/server/src/cost-allocations.int.test.ts`, contra Mantenimiento y un módulo de mentira
  (vehículos con destino de prueba); `export.int.test.ts` y `maintenance-reports.int.test.ts`.
- Pruebas de la web y `apps/web/e2e/expenses/allocate.spec.ts`.
- `pnpm check`, `pnpm build` y `pnpm test:int`.

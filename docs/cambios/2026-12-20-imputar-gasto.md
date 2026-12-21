# «Imputar a»: asociar un gasto ya creado a una entidad de un módulo

- **Estado:** aplicado (PR #89)

## Por qué

Hoy un coste solo nace en el módulo y acaba en Gastos. El camino que ya se usa es el contrario: se
fotografía el ticket en Gastos y, después, se quiere saber que era de la caldera, del coche o del
gato. Decidido el 2026-12-21 (VE-2): se imputa desde el detalle del gasto, con **un** mecanismo en
el servicio de costes del núcleo, común a Mantenimiento, Vehículos y Mascotas.

## RF afectados

- `RF-NUC-174`: nuevo; todas las reglas. `RF-NUC-145`: tres herramientas MCP.
- `RF-NUC-127` y `RF-NUC-128`: valen igual para un coste imputado; se precisa en `RF-NUC-174`.
- `RF-GAS-06`, `RF-GAS-07` y §8.1: «Imputado a», filtro por origen y `claim` del puerto.
- `RF-MAN-06`, `RF-MAN-12` y `RF-MAN-42`: gastado en el elemento, borrado e informe.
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
- **Servidor**: Mantenimiento (elementos), actividad, exportación y MCP.
- **Web**: «Imputar a…», «Cambiar» y «Quitar» en el gasto; «Gastos imputados» en el elemento y en
  el informe.

## Decisiones conservadoras, por confirmar

Visibles en pantalla:

1. En Mantenimiento solo se imputa a **elementos** del inventario, no a viviendas ni a contratos; ni
   los retirados ni los de una vivienda archivada se ofrecen.
2. Hacen falta poder editar el gasto y registrar trabajos y ver costes en el destino; lo mismo para
   quitarlo. Con el hogar saldando cuentas o archivado no se imputa ni se quita (saldando sí se quita el coste de un gasto ya borrado).
3. Quien ve los costes del elemento ve concepto, importe, fecha y pagador del gasto, aunque no
   tenga Gastos. El ticket, no.
4. Al borrar el gasto, el coste se queda en el elemento «sin gasto», con su último importe, como
   cualquier otro coste; ahí se quita o se pasa a Gastos.
5. Los gastos imputados suman en lo gastado en el elemento y en el informe, y no impiden borrarlo.
6. Un gasto que ya viene de un registro de un módulo no se imputa a otra cosa.
7. El filtro «Origen» de Gastos pasa a llamarse «Vinculado a»: incluye los que vienen de un módulo y
   los que se le han imputado.

Internas:

8. La actividad cuelga del gasto y nombra el módulo, no la entidad, que puede no verla quien la lee.

## Fuera de alcance

- **Repartir un gasto entre varias entidades.**
- Imputar en bloque, en el alta o en las ocurrencias futuras de una serie.
- Crear un registro del módulo desde el gasto (un repostaje, RF-VEH-45; un elemento, RF-MAN-60).
- Relanzar el importador de killbill sobre un gasto importado y ya imputado: reescribe el gasto sin
  avisar al núcleo, así que el coste conserva los valores anteriores hasta la próxima edición.
- La aplicación: fila «Imputado a», selector y «Gastos imputados». Los *hooks* existen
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

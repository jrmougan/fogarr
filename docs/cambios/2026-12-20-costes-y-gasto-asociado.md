# Servicio de costes del núcleo y «gasto asociado»

- **Estado:** propuesto

## Por qué

Mascotas, Vehículos y Mantenimiento registrarán costes que deben poder acabar como gastos
repartibles sin importar nada de Gastos y sin depender de que esté activo. Hace falta la pieza
común antes de empezar el primero de esos módulos.

## RF afectados

- `RF-NUC-125`: se implementa en la web (en la aplicación, solo los *hooks*).
- `RF-NUC-126`, `RF-NUC-127`, `RF-NUC-128`, `RF-NUC-129`: se implementan.
- `RF-GAS-57`: se implementa. `RF-GAS-04` (CA4) y `RF-GAS-07` (filtro por origen): se completan.

## Alcance

- **Esquema**: `core/0012_costs` (coherencia de estado y enlace; un gasto, un coste) y
  `expenses/0012_expense_origin_unique` (un gasto por origen). Las tablas ya existían.
- **Servidor**: `@/core/costs`; `CostProvider` de Gastos; `TenantDb.savepoint`, con el que el
  rechazo del proveedor deshace solo lo suyo y la operación de origen sigue.
- **Contrato** (revisión 27): `costs.list`, `costs.link` y `origin` en el gasto.
- **Web**: `<CostField />`, `<CostBadge />`, procedencia en el detalle y filtro por origen.
- **Descriptor**: `costs.readPermission`, obligatorio con entidades `costable`.

## Fuera de alcance

- Que algún módulo origine costes: se prueba con una entidad de prueba.
- Enlazar un gasto ya creado (VE-2, decisión abierta).
- Los componentes de la aplicación y la pantalla con el total y el botón en bloque de cada entidad
  (llega con el primer módulo; el *hook* existe).

## Decisiones

1. **El enlace se sincroniza en la misma transacción**, no después de confirmarla: si el
   proceso cae, importe y gasto no divergen. A los módulos de origen se les avisa por eventos.
2. **No hay bucles**: solo se propaga lo que cambia de valor, y el evento dice si vino del
   módulo (`MODULE`) o de Gastos (`PROVIDER`).
3. **Orden de bloqueo único**: origen → gasto → hogar y miembros → coste, en los dos sentidos.
4. **Un coste ya registrado solo estrena gasto si se pide** (`createExpense: true` o «Pasar a
   Gastos»): ni activar Gastos ni volver a guardar la entidad crean gastos retroactivos, ni
   rehacen uno que alguien borró.
5. **Cambio que el gasto no admite** (hogar saldando, sin permiso, Gastos desactivado): el coste
   guarda el valor nuevo y pasa a `UNLINKED` con aviso; el gasto no se toca. «Pasar a Gastos» lo
   vuelve a enlazar, con el importe del coste, sin crear otro; si antes alguien corrige el gasto,
   manda la corrección y se enlazan de nuevo. Igual si su reparto no se puede recalcular.
6. **Solo viajan los campos que cambian**: una descripción retocada en Gastos no se pisa.
7. **Al borrar el origen**, un gasto liquidado, o que el miembro u hogar no permiten borrar, se
   conserva sin procedencia. Igual si el coste estaba desenlazado o Gastos, desactivado.
8. **Un coste de 0 €** no crea gasto ni aviso. Bajar a 0 € uno enlazado lo desenlaza con aviso.

## Tareas

- [x] Contrato, migraciones y tipos del puerto.
- [x] `@/core/costs` y sus rutas.
- [x] Proveedor en Gastos, procedencia y sincronización.
- [x] *Hooks* y web.
- [x] Pruebas de integración, concurrencia y e2e.

## Verificación

- Pruebas que citan cada RF: idempotencia, concurrencia, bucles, gasto liquidado, `SETTLING` y
  `ARCHIVED`, sin permiso, Gastos desactivado y reactivado, aislamiento y libro cuadrado.
- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de Gastos.

# Vehículos, segunda parte: averías, impuesto, multas y coste total

- **Estado:** aplicado (PR #91)

## Por qué

Cierra el alcance v1 del módulo (`0014`, fase 6c) sobre la primera parte
(`2026-12-20-modulo-vehiculos.md`). Aplica además dos cambios que pidió el usuario al revisarla: la
fecha de pago del seguro y el aviso de un posible duplicado al imputar un gasto.

## RF afectados

- Se implementan `RF-VEH-05`, `RF-VEH-07c`, `RF-VEH-11`, `RF-VEH-15`, `RF-VEH-18`, `RF-VEH-19`, `RF-VEH-25`,
  `RF-VEH-27` a `RF-VEH-29`, `RF-VEH-31`, `RF-VEH-40`, las gráficas de `RF-VEH-41` y el CSV de `RF-VEH-43`.
- Se completan `RF-VEH-35` (impuesto y multas) y `RF-VEH-37` (averías).
- `RF-VEH-20`: la sugerencia de ITV, contrastada con el BOE; dos criterios nuevos.
- `RF-VEH-23`, `RF-VEH-24` y `RF-VEH-41`: la prima cuenta en la fecha de pago.
- `RF-NUC-174`: criterio nuevo, el aviso de posible duplicado.

## Alcance

- **Esquema**: `vehicles/0004_issues_taxes_fines`: averías, impuesto, multas, otros costes, la avería que
  arregla una intervención y `paidOn` en la póliza. Ninguna migración del núcleo.
- **Contrato** (revisión 40, aditivo): `issues`, `taxPayments`, `fines`, `otherCosts`, `papers`, `timeline`,
  `tco`, `serviceTemplates`, `exports`, `vehicles.remove` y `core.costs.similar`.
- **Servidor**: un solo origen de los registros con coste para el desglose, el coste total y el CSV;
  trabajo `vehicles.odometer.nudge`; herramientas MCP.
- **Web**: las pantallas de todo lo anterior, y el aviso al imputar en Gastos, para cualquier módulo.

## Fuera de alcance

- Importar un CSV: descartado por el usuario.
- Pagos fraccionados del seguro y prorrateo por meses (`RF-VEH-51`).
- La aplicación: la hace el mantenedor; los *hooks* y la lógica de los formularios ya existen.

## Decisiones confirmadas (2026-12-22)

El usuario las ha confirmado todas; la 6, con el cambio de conservar los gastos por defecto.

1. **El seguro cuenta entero en el mes en que se paga**, igual que su gasto, aunque cubra el año
   siguiente. Las pólizas ya guardadas conservan como fecha de pago la de inicio. En el coste total
   también cuenta la pagada en los 30 días anteriores a la compra del vehículo.
2. **Posible duplicado**: mismo importe exacto y tres días o menos de diferencia. Si no se puede
   comprobar, se imputa sin avisar. Por MCP, el aviso llega con la respuesta.
3. **Remolques**: sin sugerencia de ITV, porque una caravana y un remolque de carga tienen
   plazos distintos y sugerir el largo haría llegar tarde.
4. **Impuesto y multas** solo cuentan como coste cuando se pagan. Pagar el impuesto deja apuntado el
   del año siguiente con el mismo importe como estimación, salvo que ese año ya haya pasado.
5. **Una multa** no va a Gastos salvo que se marque.
6. **Borrar un vehículo para siempre** pide escribir su nombre; lo hacen `OWNER` y `ADMIN`. Por
   defecto sus gastos se conservan en Gastos y los saldos no cambian: «Borrar también sus gastos» sale
   desmarcada, también en la API, y avisa de que marcarla cambia los saldos entre miembros. Ni marcada
   borra los ya liquidados ni los que solo se le habían imputado.
7. **Dado de baja como chatarra** sin precio de venta, el vehículo vale 0 en el coste total.
8. **Una avería** avisa a quien conduce y a `OWNER` y `ADMIN`; registrar su reparación la cierra.
9. **El aviso de lectura antigua** llega al conductor principal, como mucho cada 60 días.

## Limitación conocida

- Un documento creado en el mismo instante en que se borra el vehículo puede quedar sin dueño: el
  archivador del núcleo comprueba la entidad sin bloquearla. Es anterior a este cambio.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web, prueba de extremo a extremo y revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `test:int` y Playwright en verde.

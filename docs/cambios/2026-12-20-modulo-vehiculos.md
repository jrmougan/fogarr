# Módulo Vehículos: garaje, repostajes, mantenimiento, ITV y seguro (primera parte)

- **Estado:** aplicado (PR #90)

## Por qué

Es el segundo módulo sobre el núcleo amplio (`0014`, fase 6c). Criterio de salida: «ITV y seguro
avisan con antelación y el coste anual por vehículo cuadra con los gastos enlazados». Sigue el
patrón de Mantenimiento. El usuario decidió el 2026-12-21 que no hay historial que traer (VE-9): no
hay importador, se da de alta a mano o por MCP.

## RF afectados

- Se implementan, en el servidor y la web, los requisitos MVP: `RF-VEH-01` a `04`, `07`, `07b`, `08`
  a `10`, `13`, `14`, `16`, `17`, `20`, `21`, `23`, `26`, `30`, `32`, `34` (ITV y seguro), `36`, `39` y
  `41` (totales por categoría).
- De v1, lo que salía casi solo: `RF-VEH-06`, `12`, `22`, `24`, `33`, `35`, `37`, `38` y la
  exportación del hogar de `43`.
- `RF-VEH-50` se adelanta en parte: el cambio de cuentakilómetros. `RF-VEH-48` (importar) se descarta.

## Alcance

- **Esquema**: `vehicles/0003_logs_service_obligations` (ocho tablas). Ninguna migración del núcleo.
- **Contrato** (revisión 39): `overview`, `settings`, `entities.locate`, `vehicles`, `drivers`,
  `odometerReadings`, `refuels`, `consumption`, `servicePlans`, `serviceRecords`, `inspections`,
  `insurancePolicies` y `costs`.
- **Servidor**: recordatorios, costes, contactos, documentos, agenda, exportación, avisos y actividad,
  todos del núcleo; trabajo `vehicles.reminders.sync`; 7 herramientas MCP.
- **Web**: las pantallas del apartado 6 de lo anterior.
- **«Imputar a»** (`RF-NUC-174`): un gasto suelto suma en el vehículo.

## Fuera de alcance

- **Segunda parte (otro PR)**: averías (`RF-VEH-18`, `19`), impuesto (`25`), multas (`27`, `28`), otros
  costes (`29`), coste total de propiedad (`40`), historial unificado, «Papeles» completa (`31`), CSV
  (`43`), plantillas de plan (`15`), aviso de lectura antigua (`07c`) y borrado definitivo (`05`).
- Búsqueda global: el núcleo no tiene ese servicio.
- La aplicación: la hace el mantenedor; los *hooks* ya existen.

## Decisiones confirmadas (2026-12-22)

El usuario las confirmó todas salvo la 12, que cambió.

1. **Todo lo que lleva importe crea su gasto por defecto** (repostajes, intervenciones, ITV y seguro),
   con una casilla para no hacerlo, como los recibos de Mantenimiento. La recarga en casa, no: ya
   está en la factura de la luz.
2. **Cambio de cuentakilómetros**: se apunta lo último que marcaba el viejo y lo que marca el nuevo; el
   consumo, el uso y los planes siguen contando sin saltos. Lo apuntan `MEMBER` y superiores.
3. **Un mantenimiento vencido no manda un aviso aparte**: su recordatorio pasa a hoy (o a mañana, si ya
   han pasado las 09:00) y avisa una vez. Desaparece `vehicles.servicePlan.overdue`, que duplicaba.
4. **Completar el recordatorio de un mantenimiento** desde fuera del módulo crea una intervención
   «pendiente de completar»; saltárselo no cumple nada: el plan sigue vencido y no vuelve a avisar
   hasta que se registre o se cambie.
5. **La próxima ITV sugerida no avisa** hasta que alguien la confirma.
6. **Cambiar la fecha de un gasto en Gastos** no mueve la del registro del vehículo; el importe sí.
7. **Un `LIMITED` puede apuntar repostajes y kilómetros** y cambiar los suyos. La lectura por defecto
   que decidió el usuario (N-14) necesita el acceso por módulo (`RF-NUC-36`, v1), que no existe.
8. **Recuperar un vehículo archivado** borra los datos de la venta y su lectura final.
9. **El garaje** enseña primero lo vencido, después los vehículos que conduce quien mira y luego por nombre.
10. **No se apunta nada con fecha futura.** Un alta no pone conductores; sin principal, lo es el primero.
11. **Corregir un repostaje**: cambiar la cantidad o el importe rehace el precio, y cambiar el precio, el
    importe. Quitar el ticket del repostaje no lo quita del gasto.
12. **Sustituida.** Al contratar o renovar un seguro se pide la **fecha de pago** (por defecto, hoy) y el
    gasto se crea entonces con esa fecha, aunque la póliza empiece después (segunda parte).
13. **Registrar una ITV favorable** fija la próxima fecha, aunque hubiera otra a mano, salvo que su
    validez ya haya caducado. Una fecha a mano ya pasada se ve vencida, pero no avisa.
14. **Renovar dos veces la misma póliza** no se permite (409); borrada la renovación, sí.
15. **Cumplir un mantenimiento por kilómetros sin decirlos** toma los de la última lectura de ese día.

## Límites conocidos

- Las reglas de periodicidad de la ITV (§3.13) son orientativas; se contrastan en la segunda parte.
- El coste de un vehículo cuadra con sus gastos salvo que alguien cambie la fecha del gasto en Gastos.
- Con dos energías, la cifra comparable es el coste por 100 km de las dos juntas.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web, prueba de extremo a extremo y revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `test:int` y Playwright en verde.

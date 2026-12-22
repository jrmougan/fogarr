# Módulo «Vehículos» (`vehicles`)

Garaje, repostajes, mantenimiento, averías, ITV, seguro, impuesto, multas y coste total.

- **Especificación**: [`docs/spec/05-vehiculos.md`](../../../docs/spec/05-vehiculos.md)
- **Contrato de módulo y límites de importación**: [`docs/arquitectura/02-arquitectura-modular.md`](../../../docs/arquitectura/02-arquitectura-modular.md)

## Dónde vive cada parte

| Parte | Ruta | La usan |
|---|---|---|
| Descriptor, dominio, contrato, *hooks* y textos (este paquete, `@fogarr/module-vehicles`) | `packages/modules/vehicles/src/` | Servidor, web y aplicación |
| Manifiesto de servidor, servicios, API y MCP | `apps/server/src/modules/vehicles/` | Solo el servidor |
| Interfaz web (páginas, componentes, widgets) | `apps/web/src/modules/vehicles/` | Solo la web |
| Aplicación (manifiesto, pantallas, componentes, widgets) | `apps/mobile/src/modules/vehicles/` | Solo la aplicación |
| Tablas (migraciones SQL) | `apps/server/migrations/vehicles/` | Solo el servidor |

## Estado actual

Existen, en el servidor y la web: garaje y ficha, conductores, cuentakilómetros, repostajes con consumo, planes de mantenimiento, intervenciones, averías, ITV, seguros, impuesto, multas, otros costes, costes por categoría, coste total de propiedad, historial, papeles, exportación CSV, borrado definitivo y ajustes; y 15 herramientas MCP.

- **Kilómetros acumulados**: con un cambio de cuentakilómetros, lo que marca el vehículo deja de servir para restar. Todo cálculo pasa por `odometerScale` (`src/domain/odometer-rules.ts`).
- **Nada derivado se guarda a mano**: `refreshVehicle` (servidor, `refresh.ts`) recalcula al final de cada escritura los kilómetros actuales, la última vez de cada plan y sus recordatorios. El consumo se calcula al leer.
- **Un plan** guarda su punto de partida (`baseline*`) aparte de la última vez (`lastDone*`, derivada): borrar una intervención vuelve atrás sola.
- **Un solo origen de los costes**: `cost-entries.ts` (servidor) los lee para el desglose, el coste total y el CSV. Un seguro cuenta en su fecha de pago.
- **Gastos imputados** (RF-NUC-174): un gasto suelto de Gastos suma en los costes del vehículo, categoría `ALLOCATED`.
- Contactos, documentos, costes y recordatorios son del núcleo: aquí solo hay enlaces.

## Pendiente

- La aplicación: su pantalla sigue siendo «Abrir en la web». Los *hooks* de `src/client/` ya existen; `odometerReadings.create`, `refuels.create`, `refuels.addAttachment`, `issues.create` e `issues.addAttachment` son `offline` y admiten la cola.
- La búsqueda global: depende del núcleo.

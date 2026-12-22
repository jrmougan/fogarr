# Módulo «Vehículos» (`vehicles`)

Garaje, repostajes, mantenimiento, ITV y seguro; averías, impuesto y multas, pendientes.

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

Existen, en el servidor y la web: garaje y ficha, conductores, cuentakilómetros, repostajes con consumo, planes de mantenimiento, intervenciones, ITV, seguros, costes por categoría y ajustes; y 7 herramientas MCP.

- **Kilómetros acumulados**: con un cambio de cuentakilómetros, lo que marca el vehículo deja de servir para restar. Todo cálculo pasa por `odometerScale` (`src/domain/odometer-rules.ts`).
- **Nada derivado se guarda a mano**: `refreshVehicle` (servidor, `refresh.ts`) recalcula al final de cada escritura los kilómetros actuales, la última vez de cada plan y sus recordatorios. El consumo se calcula al leer.
- **Un plan** guarda su punto de partida (`baseline*`) aparte de la última vez (`lastDone*`, derivada): borrar una intervención vuelve atrás sola.
- **Gastos imputados** (RF-NUC-174): un gasto suelto de Gastos suma en los costes del vehículo, categoría `ALLOCATED`.
- Contactos, documentos, costes y recordatorios son del núcleo: aquí solo hay enlaces.

## Pendiente

- Averías, impuesto, multas, otros costes, coste total de propiedad, historial unificado, «Papeles» completa, CSV, plantillas de plan, aviso de lectura antigua y borrado definitivo (`docs/cambios/2026-12-20-modulo-vehiculos.md`).
- La aplicación: su pantalla sigue siendo «Abrir en la web». Los *hooks* de `src/client/` ya existen; `odometerReadings.create`, `refuels.create` y `refuels.addAttachment` son `offline` y admiten la cola.
- La búsqueda global: depende del núcleo.

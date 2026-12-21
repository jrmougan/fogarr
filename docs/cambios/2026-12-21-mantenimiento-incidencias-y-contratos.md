# Módulo Mantenimiento: incidencias, contratos e informe de costes (segunda parte)

- **Estado:** aplicado (PR #88)

## Por qué

Completa el módulo de la fase 6b, cuya primera parte es
`docs/cambios/2026-12-20-modulo-mantenimiento.md`: apuntar una avería y seguirla hasta su factura,
guardar los contratos de la casa con aviso antes de que se renueven y saber cuánto cuesta la casa.

## RF afectados

- Se implementan `RF-MAN-16` (contacto y factura a mano, con la incidencia), `RF-MAN-33` a
  `RF-MAN-38`, `RF-MAN-42`, `RF-MAN-44` a `RF-MAN-47`.
- Se completan con incidencias y contratos `RF-MAN-02`, `RF-MAN-12`, `RF-MAN-31`, `RF-MAN-40`,
  `RF-MAN-41`, `RF-MAN-43`, `RF-MAN-49`, `RF-MAN-50`, `RF-MAN-52`, `RF-MAN-53` y `RF-MAN-54`.

## Alcance

- **Esquema**: `maintenance/0004_issues_contracts` (cuatro tablas y `issueId` en las
  intervenciones). Ninguna migración del núcleo.
- **Contrato** (revisión 37): `issues`, `contracts`, `bills`, `contacts.history` y `reports.costs`;
  campos nuevos en `overview`, `settings`, `interventions` y `assets.history`.
- **Servidor**: recordatorios de cita, renovación y permanencia; avisos de incidencias; costes de los
  recibos; exportación; 3 herramientas MCP más.
- **Web**: las pantallas que faltaban del apartado 6.1.

## Fuera de alcance

- «Deshacer» al completar, búsqueda global y tiempo real: dependen del núcleo.
- La aplicación: la hace el mantenedor; los *hooks* de `client/` ya existen.

## Decisiones conservadoras (confirmadas el 2026-12-21)

El usuario las revisó el 2026-12-21: todas quedan como estaban salvo la 1, que cambia.

1. **Un recibo crea su gasto** salvo que se desmarque «Añadir a Gastos», que viene marcada en la
   web y es lo que hace la API si no se dice nada, con aviso de posible duplicado. Si el hogar no
   puede crearlo (Gastos desactivado, saldando cuentas, sin permiso o importe 0), el recibo se
   guarda sin gasto, con el aviso del núcleo de costes. (Cambiada el 2026-12-21: antes no se creaba
   salvo que se marcara.)
2. **Renovar** compara la fecha que se vio: si otra persona ya renovó, 409 y no se adelanta dos veces.
3. **Una baja se puede deshacer** (`contracts.reopen`): la especificación no lo pedía.
4. **Un elemento con incidencias no se borra**, igual que con trabajos: se retira.
5. **Borrar una incidencia** conserva los trabajos que se hicieron por ella.
6. Quien solo gestiona las suyas (`LIMITED`) puede editarlas o descartarlas mientras no estén
   cerradas, sin asignar, citar ni poner importes.
7. Con la vivienda archivada, sus incidencias y contratos callan sus avisos hasta recuperarla.
8. El **CSV del informe** lo genera la web: no hay ruta de CSV en el servidor.
9. La potencia se guarda en vatios y el consumo en milésimas, sin decimales.

10. La **actividad** de un contrato no lleva su nombre ni importes, porque la ve quien no puede leer
    contratos; el informe no muestra grupos con 0 €; el consumo anual queda vacío si se mezclan
    unidades.

11. Quien sale del hogar con el módulo **desactivado** suelta sus tareas e incidencias en la primera
    conciliación diaria tras reactivarlo, no al instante.

## Cambio en el núcleo

Los recordatorios, los avisos (bandeja, punto de «sin leer» y push) y la actividad de una entidad con `readPermission` propio solo los ve, marca y recibe
quien tiene ese permiso (`RF-NUC-82`), con la regla de `@/core/document-access` que ya aplicaban los
adjuntos. Si ningún asignado puede leerla, avisa a todos los que sí. Sin esto, quien no puede leer contratos veía su nombre y sus fechas en la agenda.

## Límites conocidos

- El título del recordatorio de una visita lleva el nombre del contacto; si se le cambia el nombre, se
  corrige en la siguiente conciliación nocturna.
- La ficha de un contacto del núcleo no enlaza a su historial de Mantenimiento: no hay punto de
  extensión; se llega desde las fichas del módulo.
- Corregir en Gastos la fecha de un recibo no cambia la del recibo, que es la que usa el informe.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web y prueba de extremo a extremo.
- [x] Revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de Mantenimiento.

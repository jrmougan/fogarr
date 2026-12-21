# Módulo Mantenimiento: inventario, tareas y trabajos hechos (primera parte)

- **Estado:** aplicado (PR #86)

## Por qué

Es el primer módulo sobre el núcleo amplio (`0014`, fase 6b). Criterio de salida: «una tarea
periódica genera su recordatorio, se completa y deja intervención y coste enlazado a un gasto».
El usuario decidió el 2026-12-21 que las tareas domésticas cotidianas entran aquí (MA-1) y que no
hay importación CSV (MA-6).

## RF afectados

- Se implementan `RF-MAN-01` a `RF-MAN-15`, `RF-MAN-18` a `RF-MAN-27`, `RF-MAN-29` a `RF-MAN-31`,
  `RF-MAN-39` a `RF-MAN-41`, `RF-MAN-43`, `RF-MAN-49`, `RF-MAN-50`, `RF-MAN-52` a `RF-MAN-54` y
  `RF-MAN-59`, en el servidor y la web, sin lo que depende de incidencias y contratos.
- `RF-MAN-17`: el enlace al archivador.
- Nuevos: `RF-MAN-61` a `RF-MAN-65` («Tareas del hogar»).

## Alcance

- **Esquema**: `maintenance/0003_inventory_tasks` (siete tablas). Ninguna migración del núcleo.
- **Contrato** (revisión 36): `overview`, `settings`, `properties`, `rooms`, `assets`,
  `warranties`, `tasks`, `templates`, `chores` e `interventions`.
- **Servidor**: recordatorios, turnos, costes, contactos, documentos, propuestas a listas, agenda,
  exportación, avisos y actividad, todos del núcleo; trabajo `maintenance.reminders.reconcile`;
  9 herramientas MCP; plantillas de sistema.
- **Web**: todas las pantallas del apartado 6.1 salvo las de la segunda parte.

## Fuera de alcance

- **Segunda parte (otro PR)**: incidencias (`RF-MAN-33` a `38` y `16`), contratos y recibos
  (`45` a `47`), informe de costes (`42`) e historial de un contacto (`44`).
- «Deshacer» al completar: el núcleo no reabre recordatorios.
- Búsqueda global y tiempo real (`RF-MAN-51`): el núcleo no tiene esos servicios.
- La aplicación: la hace el mantenedor; los *hooks* de `client/` ya existen.

## Decisiones conservadoras (confirmadas el 2026-12-21)

El usuario las revisó el 2026-12-21: todas quedan como estaban salvo la 4, que cambia.

1. **«Tareas del hogar» sin tabla**: cada una es una serie de recordatorios del núcleo. No tienen
   pausa, elemento, historial ni coste.
2. Si nadie la hace antes de la siguiente vez, **se omite sola**; se puede elegir que espere.
3. **No salen en la agenda** ni en «Próximamente» salvo que se active en cada una.
4. Crearlas, editarlas y quitarlas: solo `OWNER` y `ADMIN` (`maintenance.chore.manage`); marcarlas
   u omitirlas: también `MEMBER` y `LIMITED`. (Cambiada el 2026-12-21: antes, `MEMBER` las gestionaba.)
5. **Completar una ocurrencia ya cerrada**: el mismo reintento devuelve lo hecho; otra persona
   recibe 409 con quién y cuándo.
6. **Archivar una vivienda** no pausa sus tareas: calla sus avisos hasta recuperarla.
7. **Volver a usar un elemento retirado** se permite; sus tareas siguen en pausa.
8. Los ajustes del módulo los cambia quien puede editar viviendas (`ADMIN`).
9. Los importes, el precio de compra incluido, no se envían a quien no puede ver costes.
10. **Un trabajo hecho sale en la agenda** (con su importe para quien lo ve), no en «Próximamente».
11. **Un elemento retirado** se puede corregir, pero no mover; volver a usarlo quita «sustituido por».
12. Sin elegir vivienda, las listas no enseñan lo de las **archivadas**.
13. Un trabajo con contacto y sin decir quién lo hizo **no se atribuye a nadie** del hogar.
14. **Reanudar** también vale para una tarea puntual ya hecha: empieza de nuevo.
15. Quitar el turno de una tarea deja asignada a la última persona a la que le tocaba.
16. La factura de un trabajo la puede abrir quien no ve importes: se oculta el dato, no el fichero.

## Límites conocidos

- Corregir solo el día de un trabajo no mueve la fecha de su coste ni de su gasto.
- Si se borra el trabajo de una ocurrencia, un reintento tardío la ve como saltada.
- Completar deja dos líneas de actividad: la de la tarea y la del recordatorio del núcleo.
- Las altas por MCP no llevan id de cliente: si el servidor cae justo tras guardar, el reintento
  puede duplicarlas.

## Tareas

- [x] Contrato, dominio y migración.
- [x] Servidor, MCP y exportación con pruebas.
- [x] Web y prueba de extremo a extremo.
- [x] Revisión independiente.
- [x] `docs/spec` en el mismo cambio.

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y el e2e de Mantenimiento.

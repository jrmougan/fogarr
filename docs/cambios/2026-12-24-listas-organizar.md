# Listas: organizar

- **Estado:** propuesto

## Por qué

Con el modo compra resuelto, falta que las listas se preparen solas (plantillas y recurrencia), que una tarea tenga fecha y avise, y que se pueda compartir una lista solo con algunos.

## RF afectados

- RF-LIS-21 (plantillas), RF-LIS-22 (recurrentes), RF-LIS-23 (fecha y recordatorio), RF-LIS-26 (restringida), RF-LIS-29 (aviso de asignación) y RF-LIS-30 (panel): servidor y web.
- RF-LIS-30 CA2 (búsqueda) ya existe: `modules/lists/server/search.ts` y `search-modules.int.test.ts`.
- RF-NUC-80 y RF-NUC-85: un recordatorio de una entidad que no ve todo el hogar solo existe para quien la ve.

## Alcance

- Migración `lists/0005`: `lists_template`, `lists_template_item`, `lists_recurrence`, y en `lists_list` los miembros con los que se comparte.
- API: revisión por asignar, solo con cambios aditivos.
- Trabajo `lists.recurrence.run`, cada 15 minutos.
- Avisos `lists.item.assigned` y `lists.list.shared`.

## Diseño

1. **Quién ve una lista viaja en su fila.** `lists_list.sharedWithMemberIds` (array) sustituye a la tabla `lists_list_member` del apartado 4.4. Así `canAccessList`, `whereListVisible` y `listAudience` deciden con la fila que ya tienen, y los destinatarios de antes y de ahora salen de la misma actualización. Al salir un miembro, se le quita de ahí.
2. **Los recordatorios filtran por entidad.** Hoy el núcleo solo mira el módulo y `readPermission`: el de una tarea de una lista privada lo vería todo el hogar. Las lecturas, la agenda, los avisos (bandeja, push y correo) y las acciones usarán `providers.visibility`, igual que la actividad, y fallarán en cerrado.
3. **El recordatorio sigue al elemento**, en la misma transacción: `dedupeKey` `lists.item:<id>`. Se rehace al cambiar la fecha, el asignado o quién ve la lista, y se cancela al borrar o archivar.
4. **Recurrencia sin duplicados.** `nextRunDate` avanza con una actualización condicional en la transacción que cambia la lista. Tras una parada se ejecuta una vez.
5. **Aplicar una plantilla dos veces** no repite: con la lista bloqueada, solo entran los nombres que no estén pendientes.

## Fuera de alcance

- La aplicación y el tiempo real.

## Tareas

- [ ] Visibilidad restringida y su réplica
- [ ] Recordatorios por entidad en el núcleo
- [ ] Fechas, plantillas, recurrencia y avisos
- [ ] Web y panel
- [ ] Pruebas de integración y e2e
- [ ] `docs/spec` y `AGENTS.md`

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e`. La privacidad se prueba con tres personas (quien crea la lista, quien está incluido y quien no) en cada vía.

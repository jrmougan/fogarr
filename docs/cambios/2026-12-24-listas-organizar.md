# Listas: organizar

- **Estado:** aplicado (PR #116)

## Por qué

Con el modo compra resuelto, falta que las listas se preparen solas (plantillas y recurrencia), que una tarea tenga fecha y avise, y que se pueda compartir una lista solo con algunos.

## RF afectados

- RF-LIS-21 (plantillas), RF-LIS-22 (recurrentes), RF-LIS-23 (fecha y recordatorio), RF-LIS-26 (restringida), RF-LIS-29 (aviso de asignación) y RF-LIS-30 (panel): servidor y web.
- RF-LIS-20 CA5: lo que se dejó de sugerir se puede recuperar.
- RF-LIS-30 CA2 (búsqueda) ya existía: `search-modules.int.test.ts`.
- RF-NUC-80: un recordatorio de una entidad que no ve todo el hogar solo existe para quien la ve.

## Alcance

- Migración `lists/0005`: `lists_template`, `lists_template_item`, `lists_recurrence` y `lists_list.sharedWithMemberIds`.
- API revisión 56, solo con cambios aditivos.
- Trabajo `lists.recurrence.run`, cada 15 minutos. Avisos `lists.item.assigned`, `lists.list.shared` y `lists.recurrence.full`.

## Diseño

1. **Quién ve una lista viaja en su fila** (`sharedWithMemberIds`), en vez de en la tabla que preveía la especificación: los destinatarios de antes y de ahora salen de la misma escritura.
2. **Quién ve cada entidad, en un solo sitio del núcleo** (`@/core/entity-visibility`): recordatorios, agenda, avisos, turnos y actividad preguntan a `providers.visibility`. Una entidad `memberScoped` sin regla no la ve nadie.
3. **El recordatorio sigue al elemento**, en la misma transacción (`lists.item:<id>`).
4. **Recurrencia sin duplicados**: `nextRunDate` avanza con una actualización condicional en la transacción que cambia la lista.
5. **Aplicar una plantilla dos veces** no repite: con la lista bloqueada, solo entran los nombres que no estén pendientes.
6. **Una aplicación anterior** manda «todo el hogar» al renombrar una restringida. El servidor lo rechaza si no llega también `sharedWithMemberIds`.

## Decisiones (confirmadas el 2026-12-25; la 1 y la 4, con cambios)

1. Solo quien creó una lista la restringe, elige a las personas o la abre; tampoco un `ADMIN`. Si ya no está en el hogar, cualquiera de los incluidos cambia las personas o la abre a todo el hogar, pero nadie se la queda como privada. Si vuelve, decide otra vez quien la creó.
2. Quien deja de ver una lista pierde sus tareas pendientes en ella. Quitar a alguien no le avisa.
3. Una plantilla la ve todo el hogar. Guardar así una lista que no lo es pide confirmarlo.
4. Una lista que se repite y no cabe entera no añade nada ese día, pasa a la fecha siguiente y avisa a quien puso la repetición; si ya no está o no la ve, a quien la creó; si tampoco, a nadie.
5. Al restaurar una lista archivada se salta lo que tocó mientras tanto.
6. Saldando cuentas, las listas se siguen repitiendo.
7. El correo de algo que no ve todo el hogar no lleva su título.
8. Omitir el recordatorio de una tarea no la marca, y no vuelve hasta que se le cambie la fecha.
9. Aplicar una plantilla no cuenta para los artículos frecuentes.
10. El widget enseña hasta 3 listas con pendientes y «Asignado a mí», como pide RF-LIS-30, en vez de las 5 primeras.

## Fuera de alcance

- La aplicación (salvo conservar quién ve la lista al renombrarla), el tiempo real y la fecha de una lista entera.

## Tareas

- [x] Visibilidad restringida y su réplica
- [x] Quién ve cada entidad, en el núcleo
- [x] Fechas, plantillas, recurrencia y avisos
- [x] Web y panel
- [x] Pruebas de integración y e2e
- [x] `docs/spec` y `AGENTS.md`

## Verificación

`pnpm check`, `pnpm build`, `pnpm test:int` y `pnpm test:e2e`. La privacidad se prueba con quien crea la lista, quien está incluido y quien no, en cada vía (`entity-visibility.int.test.ts`, `lists-restricted.int.test.ts`).

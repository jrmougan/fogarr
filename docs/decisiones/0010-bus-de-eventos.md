# 0010 — Bus de eventos: emisión dentro de la transacción, entrega por la cola y qué se decidió sin revisión

- **Estado:** aplicado; ocho decisiones **confirmadas por el mantenedor el 2026-12-20** (apartado 3).
- **Fecha:** 2026-12-09
- **Ámbito:** `@/core/events`, `@/core/activity`. Cambio: [`docs/cambios/2026-12-09-eventos-y-actividad.md`](../cambios/2026-12-09-eventos-y-actividad.md).

## 1. El problema del diseño anterior

`02-arquitectura-modular.md` (apartado 6.11) describía un bus **en proceso** al que se llamaba **después de confirmar** la transacción: ahí validaba, registraba la actividad y entregaba. Tiene dos huecos:

- Si el proceso cae entre el `COMMIT` y el `emit`, la escritura existe y **no hay ni auditoría ni entrega**. Para un registro de actividad que promete «todo evento auditado genera una fila» (RF-NUC-110) no vale.
- Quien emite tiene que acordarse de llamar a `emit` fuera de la transacción y de no llamarlo si se deshace; el fallo habitual (emitir dentro y que luego se deshaga) produce actividad de cosas que no pasaron.

## 2. Lo decidido

| Asunto | Decisión |
|---|---|
| Cuándo se emite | **Dentro de la transacción** de la escritura: `emit(ctx, nombre, payload, { tx })`. Los servicios del núcleo sin contexto de hogar (crear hogar, asistente, canje) usan `emitFrom(origen, …)` |
| Qué hace `emit` | Busca el evento en los descriptores (o en los del núcleo), valida el payload con su esquema, inserta la fila de `core_activity` si lleva `audit: true` y **una fila de `core_event_outbox` por suscriptor**. Nada más: no ejecuta a nadie |
| Atomicidad | Escritura, auditoría y entregas pendientes se confirman o se deshacen juntas |
| Entrega | Tras confirmar, un pase toma las filas (`FOR UPDATE SKIP LOCKED`), encola un trabajo `event.<evento>.<módulo>` por cada una y la borra. El trabajo llama al suscriptor con los reintentos de la cola (3, espera creciente desde 30 s) |
| Quién lanza el pase | El proceso que emitió, a los 25 ms, 250 ms, 2 s y 10 s (varios, porque `emit` ocurre antes del `COMMIT`), y el trabajo `core.events.dispatch` cada minuto como red de seguridad |
| Garantía | **Al menos una vez, sin orden.** Si el proceso cae entre encolar y borrar la fila, la entrega se repite. `EventDelivery.id` es el mismo en cada repetición: el manejador lo usa para ser idempotente |
| Cola parada | `emit` funciona igual (no toca la cola): las filas esperan en `core_event_outbox` y salen cuando la cola vuelve. La auditoría no depende de la cola |
| Suscriptor que falla | No afecta a quien emitió (ya confirmó) ni a los demás suscriptores (cada uno tiene su fila y su trabajo). Agotados los reintentos, el trabajo queda `failed` en `pgboss.job` |
| `mode: "inline"` | Se ejecuta en el pase de entrega, una vez; si falla se registra y no se reintenta |
| Auditoría duplicada | Imposible por reintento: la fila de `core_activity` se escribe al emitir, no al entregar |
| Sin suscriptores | No se escribe nada en `core_event_outbox`. Hoy ningún módulo consume eventos: la tabla está vacía |
| Evento sin declarar o payload no válido | `emit` lanza `EventError` y la escritura se deshace. El mensaje nombra los campos, nunca los valores |
| Secretos | Los esquemas de los eventos del núcleo son estrictos (`z.strictObject`): un campo de más no pasa. Los registros llevan nombre de evento, consumidor e identificador de entrega; nunca el payload |

No se usa la inserción transaccional de pg-boss (`send` con el cliente de la transacción): ataría `emit` a que la cola esté instalada y en marcha, y el cliente acotado no admite SQL crudo.

## 3. Decisiones conservadoras, confirmadas por el mantenedor el 2026-12-20

1. **`emit` dentro de la transacción** (apartado 2), en contra del texto anterior de arquitectura, que se corrige.
2. **Tabla nueva `core_event_outbox`**, de hogar, con su política RLS escrita.
3. **Los suscriptores reciben `EventDelivery`** (`id`, `event`, `householdId`, `payload`, `actor`, `occurredAt`, `db` acotado, `now`) y **no un `HouseholdContext`**: construirlo exige decidir el actor de sistema, que sigue pendiente (`0009`, 3.6). Cambia el tipo `EventSubscription.handler`; ningún módulo lo usaba.
4. **Un suscriptor no se ejecuta en un hogar donde su módulo no está activo** (ni si está retirado de la instancia: desde el 2026-12-22 esas entregas esperan a que vuelva, `docs/cambios/2026-12-22-reactivar-gastos-y-modulos-retirados.md`), como los trabajos (RF-NUC-58). Consecuencia: un módulo no recibe `core.module.disabled` de sí mismo; para eso está `lifecycle.onDisable`.
5. **La actividad no guarda nombres de personas.** `summaryParams` lleva `{ member: <id> }` o `{ i18n: <clave> }` y se resuelve al leer. Un miembro anonimizado al expulsarlo (RF-NUC-38) aparece como «Antiguo miembro» también en el historial. La alternativa (congelar el nombre) deshace la anonimización. Los cambios de ajustes (`changes`) sí guardan valores: el nombre del hogar, su zona horaria.
6. **«Solo inserción» se exige en el cliente acotado** (`ctx.db` rechaza `update`, `delete` y `on conflict do update` sobre `core_activity`) y en que no existe ninguna ruta ni función de escritura. No hay disparador en PostgreSQL: bloquearía el borrado en cascada del hogar, el `SET NULL` de `actorMemberId` y la retención (RF-NUC-114). Un módulo sigue pudiendo **insertar** con `ctx.db`; no hay regla de lint que lo impida.
7. **Crear un hogar por la API emite `core.household.created` pero no `core.member.joined`**: el `via` del evento (`setup`, `invite`, `managed`, `claim`, `guest`) no tiene valor para «creador». El asistente sí lo emite, con `setup`.
8. **Una entrega que agota los reintentos se queda `failed` en la cola**, sin aviso: `/admin/status` no las enseña y no hay correo.

## 4. Lo que queda fuera

Orden entre entregas; una vista de entregas fallidas; reacciones del núcleo a sus propios eventos (`01-nucleo.md`, apartado 9.2); `forEachHousehold`; cronología en la web.

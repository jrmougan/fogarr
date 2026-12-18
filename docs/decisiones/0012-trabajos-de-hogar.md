# 0012 — Trabajos de hogar: `forEachHousehold` y el actor de sistema

- **Estado:** aplicado; cuatro decisiones **confirmadas por el mantenedor el 2026-12-18** (apartado 3).
- **Fecha:** 2026-12-10
- **Ámbito:** `@/core/jobs` (`households.ts`). Cambio: [`docs/cambios/2026-12-10-gastos-presupuestos-y-recurrentes.md`](../cambios/2026-12-10-gastos-presupuestos-y-recurrentes.md).

## 1. El problema

[`0009`](0009-trabajos-y-copias.md) (apartado 3, punto 6) dejó fuera `forEachHousehold` porque
exigía decidir «qué miembro y qué permisos tiene el actor de sistema». La arquitectura
(`02-arquitectura-modular.md`, `03-tenancy-y-seguridad.md`) hablaba de un `HouseholdContext`
con `actor.kind = "system"` construido con `systemContext(householdId)`.

El primer trabajo de hogar es el de los gastos recurrentes (RF-GAS-51): cada hora, por cada
hogar, crea los gastos que tocan. Un `HouseholdContext` lleva un miembro, su rol y `can()`:
para dárselo a un trabajo habría que inventar un miembro (¿el propietario?, ¿uno ficticio?)
o un rol que lo puede todo. Las dos cosas son peligrosas: un contexto así pasa cualquier
`requirePermission` y cualquier servicio pensado para una persona lo aceptaría.

## 2. Lo decidido

`forEachHousehold(moduleId, { now, signal?, statuses? }, fn)` entrega a `fn`, por cada hogar,
un **`HouseholdJobScope`**, que **no** es un `HouseholdContext`:

| Campo | Contenido |
|---|---|
| `householdId`, `household` | El hogar: `id`, `type`, `status`, `timezone`, `currency` |
| `db` | El mismo cliente acotado (`TenantDb`) que `ctx.db`: falla en cerrado fuera del hogar |
| `actor` | `{ kind: "system", memberId: null }` |
| `now` | El reloj de la ejecución (inyectado) |

- **Sin miembro y sin permisos.** No hay `can()` ni `member`. El código del trabajo no puede
  llamar a un servicio que empiece por `requirePermission(ctx, …)`: no compila. Lo que el
  trabajo hace se escribe aparte, sobre `scope.db`, y es responsable de sus propias reglas.
- **Qué hogares.** Los que tienen el módulo activado (`core_household_module.enabled`), no
  desactivado en la instancia, y en uno de los estados pedidos (por defecto, solo `ACTIVE`).
  Es la única consulta sin acotar, y vive en el núcleo.
- **Un hogar que falla no para a los demás.** Cada hogar va en su `try`; del fallo se
  registra solo el identificador del hogar y el nombre del error. Al acabar, si alguno
  falló, el trabajo lanza para que pg-boss lo reintente: por eso `fn` debe ser idempotente.
- **Eventos y actividad.** El trabajo emite con `emitFrom({ householdId, db, actor, now }, …)`,
  que ya existía para el núcleo: la actividad queda con `actorKind: "system"` y sin miembro.

`systemContext(householdId)` no se ha creado. Los manejadores de eventos entre módulos que
lo citan (`02-gastos.md` §9, `06-mantenimiento.md`) siguen pendientes; cuando lleguen
deberían recibir este mismo ámbito.

## 3. Confirmado por el mantenedor (2026-12-18)

1. **El actor de sistema no es un miembro ni tiene permisos** (lo de arriba), en vez de un
   `HouseholdContext` con un rol de sistema.
2. **Autoría de lo que crea un trabajo**: la decide cada módulo. En Gastos, el gasto de una
   serie figura como registrado por quien creó la serie y su actividad va a nombre del
   sistema (RF-GAS-51 CA11).
3. **Por defecto solo hogares `ACTIVE`.** Un trabajo que deba entrar en hogares `SETTLING` o
   `ARCHIVED` (una purga, por ejemplo) lo pide con `statuses`.
4. **Los hogares se recorren en serie**, por identificador, dentro de una sola ejecución del
   trabajo. Con miles de hogares habría que trocear; hoy no compensa.

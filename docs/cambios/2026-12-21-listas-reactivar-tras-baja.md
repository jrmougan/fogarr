# Reactivar Listas aplica las bajas que no se entregaron

- **Estado:** aplicado (PR #87)

## Por qué

El bus no entrega eventos a un módulo desactivado (RF-NUC-58) y no los repite. Si un miembro
salía del hogar con Listas desactivado, al reactivarlo seguían activas sus listas privadas, que
nadie ve, y pendientes a su nombre los elementos que tenía asignados. Lo encontró la revisión
del PR 85.

## RF afectados

- `RF-LIS-06`: CA5 nuevo.
- `RF-LIS-15`: el CA5 remite al anterior.

## Alcance

- **Servidor**: `lifecycle.onEnable` de Listas (`server/lifecycle.ts`) llama a `releaseDeparted`,
  que reutiliza la pasada de `on-member-left.ts` para todos los miembros no activos a la vez, en la
  transacción que activa el módulo y anotando los cambios para la sincronización.
- **Sin cambios** de contrato, esquema ni clientes. `API_REVISION` no cambia.

## Fuera de alcance

- Un módulo retirado de la instancia (`FOGARR_DISABLED_MODULES`) que vuelve: no pasa por
  `onEnable`, así que las bajas de ese tiempo no se aplican hasta desactivarlo y reactivarlo.
- Gastos con `core.attachment.deleted`: el mismo hueco, ya anotado en `AGENTS.md`.

## Decisiones

1. **Al reactivar se hace lo mismo que con la baja** (decidido por el coordinador): archivar las
   privadas y soltar lo pendiente. Lo marcado conserva la asignación.

## Tareas

- [x] `releaseDeparted` y `prepareLists`.
- [x] Pruebas de integración: varias bajas y una vuelta, repetición, y cruce con otras escrituras.
- [x] `docs/spec/03-listas.md` y `AGENTS.md`.

## Verificación

- `pnpm check`, `pnpm build`, `pnpm test:int` y los e2e de Listas y hogares en verde.

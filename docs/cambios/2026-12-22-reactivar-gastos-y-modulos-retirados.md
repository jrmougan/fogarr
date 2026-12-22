# Reactivar Gastos pone al día los tickets, y un módulo retirado recupera sus eventos

- **Estado:** aplicado (PR #92)

## Por qué

El bus descarta las entregas a un módulo desactivado (RF-NUC-58). Quedaron tres huecos anotados en
el PR 87:

- Borrar la foto de un ticket con Gastos desactivado dejaba el gasto apuntando a ella para siempre.
- Una lectura de ticket en cola al desactivar Gastos se quedaba pendiente, sin aviso.
- Un módulo retirado con `FOGARR_DISABLED_MODULES` que vuelve no pasa por `lifecycle.onEnable`, así
  que ni esos dos arreglos ni el de las bajas en Listas le servían.

## RF afectados

- `RF-GAS-32`: CA3 nuevo (la foto borrada).
- `RF-GAS-75`: CA7 nuevo (la lectura que esperaba).
- `RF-NUC-55`: los eventos de un módulo retirado esperan a que vuelva.

## Alcance

- **Gastos**: `lifecycle.onEnable` (`server/lifecycle.ts`), en la transacción que activa el módulo,
  suelta las fotos que ya no existen y vuelve a pedir las lecturas sin terminar. La lectura la hace
  después el trabajo de siempre, con su cuota y sus avisos.
- **Bus**: el pase de entrega no toca las filas de `core_event_outbox` de un módulo retirado, y un
  trabajo que ya estaba encolado devuelve la suya a la tabla. Al volver se entregan con normalidad.
- **Bus**: antes de descartar una entrega se espera (`FOR SHARE`) a una activación en curso. Sin
  eso, lo que ocurriera mientras el módulo se activa podía perderse.
- **Sin cambios** de contrato, esquema ni clientes. `API_REVISION` no cambia.

## Fuera de alcance

- Lo ya descartado antes de este cambio con un módulo retirado: se recupera desactivándolo y
  reactivándolo en cada hogar.
- Una caducidad para las entregas que esperan: son pocas filas, con identificadores y, en
  las de costes, un importe sin nombre, y se van con su hogar.
- Mantenimiento y Vehículos no recuperaban el importe de un gasto editado con el módulo desactivado
  en el hogar: resuelto en `2026-12-22-documentos-huerfanos-e-importes.md`.

## Decisiones conservadoras

1. **PENDIENTE DE CONFIRMAR. Las lecturas se reanudan, no se cierran**: quien hizo la foto recibe «Ticket listo para
   revisar» aunque hayan pasado semanas.
2. **Las entregas de un módulo retirado se guardan sin límite de tiempo.** Confirmada por el
   usuario (2026-12-22).
3. **En pantallas de menos de 640 px, «Cerrar sesión» es solo un icono.** Confirmada (2026-12-22).
4. **Un nombre de hogar largo se recorta en la cabecera y ocupa varias líneas en el selector.**
   Confirmada (2026-12-22).

## Tareas

- [x] `prepareExpenses`, `releaseMissedDeletions` y `resumeScanRequests`.
- [x] Entregas de un módulo retirado y espera a la activación en curso.
- [x] Pruebas de integración, también a la vez.
- [x] `docs/spec`, arquitectura, `0010` y `AGENTS.md`.

## Verificación

- `pnpm check`, `pnpm build` y `pnpm test:int` en verde.

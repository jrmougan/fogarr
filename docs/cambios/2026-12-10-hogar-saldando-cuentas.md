# Hogar «Saldando cuentas»: `SETTLING` a mano desde los ajustes

- **Estado:** aplicado (PR #50)

## Por qué

Gastos ya corta sus escrituras con el hogar en `SETTLING` (RF-GAS-09), pero nadie podía fijar
ese estado: `households.setStatus` solo admitía `ACTIVE` y `ARCHIVED`, y RF-NUC-25 lo decía así
mientras `02-gastos.md` (corte del MVP, punto b) afirmaba lo contrario. El mantenedor aceptó el
2026-12-10 (decisión D2 del análisis de Gastos) habilitar `ACTIVE↔SETTLING` en el MVP, **sin**
liquidaciones automáticas: «cerrar para liquidar» (RF-GAS-42) sigue siendo v1.

## RF afectados

- `RF-NUC-25`: se implementa `SETTLING` (transiciones `ACTIVE→SETTLING`, `SETTLING→ACTIVE` y
  `SETTLING→ARCHIVED`); se quita la frase «solo admite `ACTIVE` y `ARCHIVED`» y se dice quién y
  dónde lo cambia (`docs/spec/01-nucleo.md`).
- `RF-NUC-63`: la franja de estado persistente de la cabecera también para `SETTLING` (web).
- `RF-GAS-09`: sin cambio de texto; ahora se recorre de extremo a extremo por la API.
- `docs/spec/02-gastos.md`: el punto (b) del corte del MVP deja de contradecir RF-NUC-25 y la
  reacción a `core.household.statusChanged` (crear las liquidaciones del plan) queda marcada v1.

## Alcance

- **Contrato** (revisión 23, aditivo): `households.setStatus` admite `status: "SETTLING"`. La
  salida ya lo admitía. Mismo permiso (`core.household.archive`, `OWNER`), mismos errores y
  mismo evento (`core.household.statusChanged`, con actividad: «El hogar pasó de activo a
  saldando cuentas»).
- **Servidor**: `setHouseholdStatus` ya validaba con `canTransitionStatus`, que tenía las
  transiciones de RF-NUC-25; solo cambia la entrada. `archivedAt` se sella solo al archivar.
  Pasar a `SETTLING` no crea liquidaciones ni toca saldos.
- **Web**: en `/h/{id}/settings` (zona de peligro), «Pasar a «Saldando cuentas»» y «Volver a
  activo», ambos con confirmación; franja «Este hogar está saldando cuentas…» bajo la cabecera
  (RF-NUC-63) y aviso propio en las pantallas de Gastos (pestañas, detalle, alta y edición).
  Los controles de Gastos ya se ocultaban con `status !== "ACTIVE"`.
- **Aplicación**: muestra el estado (panel e inicio de Gastos) y ya respetaba el 409: sus
  controles se ocultan fuera de `ACTIVE` (`data/view.ts`) y un alta encolada que llega con el
  hogar en `SETTLING` queda `FAILED` visible en «Pendientes», como cualquier 4xx.
- **Textos**: `HOUSEHOLD_NOT_WRITABLE` deja de decir solo «archivado»; el estado de la
  actividad pasa de «en liquidación» a «saldando cuentas».

## Fuera de alcance

- «Cerrar para liquidar» (RF-GAS-42, v1): crear solas las liquidaciones del plan al pasar a
  `SETTLING`; Gastos sigue sin consumir `core.household.statusChanged`.
- Cambiar el estado desde la aplicación: el control queda solo en la web.
- Avisar a los miembros del cambio de estado (no hay tipo de aviso en RF-NUC-92).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. **El control se ofrece en todo hogar no personal**, tenga o no Gastos activado (el estado es
   del núcleo). Sin Gastos, `SETTLING` no cambia nada visible salvo la franja.
2. **Quién**: solo `OWNER` (el mismo permiso que archivar, `core.household.archive`), como dice
   RF-NUC-25; un `ADMIN` no puede.
3. **Recurrentes al volver a `ACTIVE`**: el trabajo de recurrentes solo recorre hogares
   `ACTIVE`; al volver, crea las ocurrencias atrasadas del periodo `SETTLING` (hasta 60 por
   serie y ejecución), como ya decía `02-gastos.md` §9. No se omiten.

## Tareas

- [x] Contrato: `SETTLING` en `REQUESTABLE_HOUSEHOLD_STATUSES`, `API_REVISION` 23,
  `CHANGES.md` y `openapi.json`.
- [x] Servidor: comentario y mensaje de `setHouseholdStatus` al día.
- [x] Web: control con confirmación, franja de la cabecera y aviso en Gastos.
- [x] Aplicación: aviso en el panel y en el inicio de Gastos.
- [x] `docs/spec` (RF-NUC-25, corte del MVP y eventos consumidos de Gastos) y `AGENTS.md`.
- [x] Pruebas de integración del flujo completo.

## Verificación

- `households.int.test.ts`: «RF-NUC-25 (SETTLING): …» (transiciones, `archivedAt`, el núcleo
  sigue escribible), `ARCHIVED → SETTLING` 409 y el hogar personal 409 `POLICY_NOT_ALLOWED`.
- `expenses-settlements.int.test.ts`: «RF-NUC-25 (SETTLING), RF-GAS-09 CA1 y CA2: …» — el
  `OWNER` pasa a `SETTLING` por la API (un `ADMIN`, 403), alta, edición y borrado de gastos 409
  `HOUSEHOLD_NOT_WRITABLE`, se declara y confirma el pago del plan hasta saldos cero, vuelve a
  `ACTIVE`, se apunta otra vez y la actividad recoge los dos cambios.
- `apps/web/e2e/core/households.spec.ts`: «RF-NUC-25 (SETTLING), RF-NUC-63 (franja de estado), RF-GAS-09: …» (confirmación, franja, aviso de Gastos sin «Nuevo gasto», volver a activo).
- `pnpm check`, `pnpm build`, `pnpm test:int` y las e2e de hogares y Gastos.

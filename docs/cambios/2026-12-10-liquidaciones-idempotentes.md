# Liquidaciones idempotentes y con versión

- **Estado:** aplicado (PR #44)

## Por qué

Un reintento de «Me han pagado» tras perder la respuesta creaba otra liquidación `CONFIRMED` con su asiento: el saldo bajaba dos veces. Además, el deudor podía cambiar el importe de un pago pendiente sin que el receptor lo supiera, y el receptor confirmaba un importe que no había visto (RF-GAS-38 CA2 solo protegía el estado). Es el bloqueante B2 del informe de Gastos para el MVP.

## RF afectados

- `RF-GAS-37`: nuevo CA6 (`id` de cliente en el alta, misma regla que RF-GAS-01 CA6); se edita en `docs/spec/02-gastos.md`.
- `RF-GAS-38`: nuevo CA5 (`expectedUpdatedAt` al confirmar y rechazar, 409 `SETTLEMENT_CONFLICT`).
- `RF-GAS-39`: nuevo CA4 (`expectedUpdatedAt` al editar y nuevo aviso al receptor, uno por versión).
- §5.3 (tabla de la API), §6.4 (paso 5) y §8.4 (fila «Pago corregido»; editar ya no es «sin aviso») de `02-gastos.md`.

## Alcance

- **Contrato** (aditivo, revisión 21): `settlements.create` admite `id?`; `update`, `confirm` y `reject` admiten `expectedUpdatedAt?`; código nuevo `SETTLEMENT_CONFLICT` (409, con `data.updatedAt`) e `INVALID_ID` en `create`. Ninguna ruta pasa a ser `offline` ni usa `Idempotency-Key`.
- **Servidor** (`settlements.service.ts`): «mismo contenido» compara lo que la petición dice de forma explícita (receptor, importe y, si vienen, deudor, fecha, método y nota); el estado no cuenta. Dos altas simultáneas con el mismo `id` chocan con la clave primaria y la segunda devuelve la que ganó. La versión se compara con la fila bloqueada y solo si sigue en el estado de partida: una ya resuelta responde, como antes, `SETTLEMENT_NOT_PENDING`. Editar con cambios vuelve a avisar al receptor (tipo `expenses.settlement.requested`, texto «Pago corregido», `dedupeKey` `expenses.settlement:<id>:requested:<updatedAt>`).
- **Hooks** (`use-settlements.ts`): tras `SETTLEMENT_CONFLICT`, `SETTLEMENT_NOT_PENDING`, `SETTLEMENT_NOT_CONFIRMED` o `CONFLICT` se vuelve a leer todo Gastos; `isSettlementConflict(error)`.
- **Web**: el diálogo de pago genera el `id` al abrirse y lo reutiliza en cada reintento; al editar envía la versión con la que se abrió y, ante el 409, ofrece «Volver a cargar» (vuelve a montar el formulario con los datos al día). «Confirmar» envía la versión pintada; «Rechazar», la que había al abrir la pregunta (si hay conflicto, la pregunta se cierra y el aviso queda bajo los botones).
- **Aplicación**: la hoja de «Pagar» / «Me han pagado» genera el `id` al abrirse; «Confirmar» y «Rechazar» envían la versión. Un servidor anterior a la revisión 21 ignora los campos nuevos (los esquemas de entrada no son estrictos), así que no hace falta `useServerSupports`.

## Fuera de alcance

- `cancel` y `void` sin versión: no cambian importes y su carrera ya la resuelve la actualización condicional (RF-GAS-38 CA2).
- Edición de pagos en la aplicación (no existe; sigue en la web).
- Marcar como leído o retirar el aviso anterior cuando llega «Pago corregido».

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Un reintento del alta con el mismo `id` sobre un pago ya **editado** (su contenido ya no coincide) responde 409 `CONFLICT`, no el pago editado. Si el usuario cambia el formulario tras un fallo y vuelve a enviarlo con el mismo `id`, también 409: se prefiere el conflicto visible a un segundo pago.
2. Cualquier edición con cambios (también solo la nota o la fecha) vuelve a avisar al receptor, no solo un cambio de importe.
3. El aviso de la corrección reutiliza el tipo `expenses.settlement.requested` (mismo destino, mismas reglas de push) con otro texto, en lugar de un tipo nuevo.

## Tareas

- [x] Esquemas (`domain/types.ts`) y contrato, `API_REVISION` 21, `CHANGES.md` y `openapi.json`.
- [x] Servicio: `id` de cliente, versión y aviso al editar.
- [x] Hooks, web y aplicación.
- [x] `docs/spec/02-gastos.md`, este documento y `AGENTS.md`.

## Verificación

- Integración (`apps/server/src/expenses-settlements.int.test.ts`, «reintentos y versiones»): `RF-GAS-37 CA6` (doble «Me han pagado» → una fila, un asiento, un aviso; otro contenido, otro hogar y `id` no válido; tres envíos simultáneos), `RF-GAS-38 CA5` (confirmar y rechazar sobre versión antigua → 409 sin asiento) y `RF-GAS-39 CA4` (edición con versión antigua → 409; un aviso «Pago corregido» por versión).
- E2e web (`apps/web/e2e/expenses/settlements.spec.ts`, §10.2 punto 5): Leo declara el pago desde el plan, lo corrige mientras Ana lo tiene delante, «Confirmar» de Ana avisa y enseña el importe nuevo, y Ana confirma ese.
- `pnpm check` y `pnpm build` en verde.

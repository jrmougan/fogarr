# Con el hogar «Saldando cuentas» no se pinta el formulario de gasto

- **Estado:** aplicado

## Por qué

En la prueba manual de la web del 2026-12-18, con el hogar en `SETTLING` el inicio de Gastos
ya no ofrecía «Nuevo gasto», pero entrando en `/expenses/new` por la URL el formulario se
podía rellenar entero y al guardar el servidor respondía 409 `HOUSEHOLD_NOT_WRITABLE`: se
perdía lo tecleado. El usuario eligió la opción conservadora: no ofrecer el formulario.

## RF afectados

- `RF-GAS-09`: CA4 nuevo. Editado en `docs/spec/02-gastos.md`.

## Alcance

- **Web** (`apps/web/src/modules/expenses/pages/expense-form-pages.tsx`): el alta, la edición
  y la revisión del ticket leído en segundo plano solo pintan el formulario con el hogar
  `ACTIVE`. Si no, muestran el aviso de «Saldando cuentas» (la franja del hogar en
  `ARCHIVED`) y una tarjeta con «Volver». En el alta sigue el selector de hogar (con otro
  hogar activo se puede apuntar allí).
- **Textos**: `expenses.form.notWritable` y `expenses.form.notWritableBack` en `es`.
- **Sin cambios** de contrato, esquema ni servidor (el servidor ya lo rechazaba, CA1).
  `API_REVISION` no cambia.

## Fuera de alcance

- **La aplicación**: no se toca aquí; se revisará al retomar el desarrollo móvil (el usuario
  lo hará en el Mac o con un móvil Android).
- Los widgets del panel: no tienen alta propia.

## Decisiones

1. **Se oculta el formulario, no solo el botón de guardar**: así no se teclea nada que no se
   pueda guardar.
2. **Cualquier estado que no sea `ACTIVE`**, también `ARCHIVED`, que el servidor rechaza igual.

## Tareas

- [x] Web: alta, edición y revisión.
- [x] Prueba de componente (`expense-form.test.tsx`, RF-GAS-09): alta y edición en `SETTLING`.
- [x] e2e (`core/households.spec.ts`): `/expenses/new` en `SETTLING` no tiene formulario.
- [x] `docs/spec/02-gastos.md`: RF-GAS-09 CA4.

## Verificación

- `pnpm check`, `pnpm build` y `pnpm test:e2e` (`core/households.spec.ts`) en verde.

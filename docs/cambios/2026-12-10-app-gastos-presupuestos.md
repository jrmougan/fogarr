# Presupuestos de solo lectura en la aplicación

- **Estado:** aplicado (PR #43)

## Por qué

`docs/spec/02-gastos.md` §6 marcaba `/expenses/budgets` como `web + app`, pero la aplicación no
tenía la pantalla (`2026-12-10-app-gastos.md` la dejó fuera sin corregir la especificación). El
mantenedor decidió (D16 del análisis de Gastos para el MVP) que en el MVP la aplicación
**consulta** los presupuestos con selector de mes y que fijarlos, cambiarlos o quitarlos sigue
siendo cosa de la web. Este cambio implementa la pantalla y ajusta §6 para que diga eso.

## RF afectados

- `RF-GAS-48`: se implementa la consulta en la aplicación (gastado, límite, porcentaje,
  semáforo y «Sin presupuesto»). El botón para fijar un presupuesto (CA4) sigue solo en la
  web; lo dice §6.
- `RF-GAS-49`: selector de mes en la aplicación (CA3, consultar cualquier mes). Borrar y fijar
  desde un mes (CA4, CA5) siguen solo en la web.
- `docs/spec/02-gastos.md` §6: la fila de `/expenses/budgets` pasa a «web + app (app: solo
  lectura)».

## Alcance

- **Aplicación:** `modules/expenses/screens/budgets-screen.tsx` en
  `/h/{id}/expenses/budgets` (misma ruta que la web). Usa el *hook* compartido `useBudgets`
  (`contract.expenses.budgets.list`) y `useCategories`: porcentaje, semáforo y «Sin
  presupuesto» salen tal cual de la API; la pantalla solo recorta la barra al 100 % con
  `budgetProgress` del dominio, como la web. Flechas de mes y «Ir al mes actual» (volver al
  mes en curso es no pedir ninguno: lo decide el servidor en la zona del hogar). El semáforo
  lleva símbolo y texto, no solo color; la barra es un `progressbar` accesible. Sin conexión
  enseña lo último guardado (caché persistida) con el aviso «Sin conexión · actualizado…».
  Con `expenses.budget.manage`, una nota y «Cambiar en la web», que abre la misma ruta en el
  navegador del sistema.
- **Inicio de Gastos de la aplicación:** botón «Presupuestos» con `expenses.budget.read`
  (también en el hogar personal, como la pestaña de la web).
- **Textos:** `expenses.app.budgetsInWeb` y `expenses.app.budgetsOpenWeb`; el resto reutiliza
  `expenses.budgets.*` de la web.
- **Sin cambios** en el contrato, el esquema, el servidor ni la web.

## Fuera de alcance

- Fijar, cambiar o quitar presupuestos en la aplicación (v1 si se pide).
- Otras pantallas o elementos de §6 marcados `web + app` que la aplicación aún no tiene: los
  filtros y el resumen del mes en el inicio de Gastos (la cronología no tiene filtros) y crear
  una etiqueta al vuelo desde el formulario (decisión 4 de `2026-12-10-app-gastos.md`). Quedan
  para su propio cambio; §6 no se toca en esas filas.

## Tareas

- [x] Pantalla de presupuestos de solo lectura con selector de mes.
- [x] Ruta `src/app/(app)/h/[householdId]/expenses/budgets.tsx`.
- [x] Enlace desde el inicio de Gastos.
- [x] Textos i18n.
- [x] Prueba `jest-expo` de la pantalla.
- [x] §6 de `02-gastos.md` y `AGENTS.md`.

## Verificación

- `apps/mobile/src/modules/expenses/screens/budgets-screen.test.tsx`: `RF-GAS-48 (aplicación,
  solo lectura)` (datos de la API sin recalcular, barra recortada, «Sin presupuesto», sin
  controles de escritura, «Cambiar en la web» solo con permiso), `RF-GAS-48 (aplicación, sin
  conexión)` y `RF-GAS-49 (aplicación)` (selector de mes).
- `pnpm check` y `pnpm build` en verde.
- No se ha abierto en ningún simulador.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. «Cambiar en la web» solo se muestra a quien tiene `expenses.budget.manage` y el hogar está
   `ACTIVE`; el resto ve la pantalla sin la nota.
2. El enlace «Presupuestos» del inicio es un botón al pie (junto a «Historial de pagos»), no
   una pestaña ni un widget.

# Aplicación: filtros de la cronología, resumen del mes y etiqueta al vuelo

- **Estado:** aplicado

## Por qué

`docs/spec/02-gastos.md` §6 marca el inicio de Gastos («saldo, pagos por confirmar, resumen del
mes, cronología con filtros») como `web + app` y dice que crear una etiqueta al vuelo desde el
formulario «sí está en los dos clientes». La aplicación no tenía filtros ni resumen del mes en
el inicio, y su propuesta (`2026-12-10-app-gastos.md`, decisión 4) dejaba las etiquetas nuevas
para la web. Es el hallazgo B9 del análisis de Gastos y la decisión D16, ACEPTADA por el
usuario. La especificación manda: se corrige la aplicación, no §6.

## RF afectados

- `RF-GAS-07`: llega a la aplicación con sus filtros (texto, categoría, etiqueta, quién pagó,
  periodo o rango y «Con ticket») y el resumen del filtro. Sin cambio de texto.
- `RF-GAS-47`: crear al vuelo desde el formulario, también en la aplicación. Sin cambio de texto.
- `RF-GAS-56` CA4: el resumen del mes se ve además en el inicio de Gastos de la aplicación, con
  los mismos datos que el widget. Sin cambio de texto.

## Alcance

- **Contrato, esquema y servidor: nada.** Sin subir `API_REVISION`: el listado ya filtraba
  (revisión 12 y 14), `analytics.summary` existe (16) y `tags.create` también (12).
- **Dominio compartido:** `domain/expense-search.ts` (puro): del filtro de la pantalla
  (`ExpenseSearch`) a los parámetros de `expenses.list` (`expenseFiltersFromSearch`), «¿hay
  filtro?» y la fecha tecleada como `AAAA-MM-DD`. La web lo adopta en su inicio: los dos
  clientes piden exactamente lo mismo.
- **Aplicación:**
  - Inicio: filtros plegados bajo «Filtrar» (fichas de categoría, etiqueta, quién pagó y
    periodo; texto con «Buscar»; «Desde» y «Hasta» tecleados; «Con ticket»; «Quitar
    filtros»), resumen «N gastos · total» del servidor y «Ningún gasto cumple esos filtros».
    Los filtros viven en el estado de la pantalla (no hay URL).
  - Resumen del mes en el inicio, con `expenses.analytics.read`; el widget y el inicio comparten
    `MonthSummaryView` (nada se suma en la pantalla).
  - Formulario: «Etiqueta nueva» + «Añadir etiqueta» con `expenses.tag.manage`. Va DIRECTA con
    `tags.create`, nunca por la cola (no es `offline: true`); sin conexión el campo se desactiva
    y se explica. La etiqueta creada entra en la lista guardada y queda marcada en el gasto.

## Fuera de alcance

- Selector de fecha nativo (sigue el texto `AAAA-MM-DD`, decisión 3 de `2026-12-10-app-gastos.md`).
- Pagos intercalados en la cronología de la aplicación (decisión 5 de esa propuesta).
- Varias categorías o etiquetas a la vez (la web tampoco las ofrece; la API sí).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Con algún filtro puesto, las altas aún en la cola NO se pintan en la cronología (el servidor
   no las ha filtrado); se avisa con «Con filtros no se ven los gastos pendientes de enviar».
2. Los filtros no se recuerdan al salir de la pantalla (la web los guarda en la URL).
3. Quién pagó solo se ofrece con más de un miembro (en el hogar personal no aporta nada).
4. El resumen del filtro se enseña siempre, como en la web.

## Tareas

- [x] Dominio: `expense-search.ts` con pruebas; la web lo usa.
- [x] Aplicación: `useExpenseTimeline` con filtro, `useCreateTagNow`, `ExpenseFilters`,
  `MonthSummaryView`, inicio y formulario.
- [x] Textos `expenses.app.*` en `es`.
- [x] `2026-12-10-app-gastos.md` (decisión 4 revisada) y `AGENTS.md`.

## Verificación

- Vitest: `domain/expense-search.test.ts` (RF-GAS-07).
- `jest-expo`: `screens/expenses-home-screen.test.tsx` (RF-GAS-07, RF-GAS-56 CA4),
  `data/hooks.test.tsx` (RF-GAS-07, RF-GAS-47) y `components/expense-form.test.tsx` (RF-GAS-47).
- `pnpm check` y `pnpm build`. Sin simulador.

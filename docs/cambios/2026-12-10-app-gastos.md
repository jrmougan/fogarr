# Gastos en la aplicación (segundo corte de la fase 4)

- **Estado:** aplicado (PR #39)

## Por qué

killbill no se apaga hasta que la aplicación tenga Listas y Gastos (`0008`, punto 6). Listas ya
está; Gastos en la aplicación es «Abrir en la web», así que no se puede apuntar un gasto en el
bar sin cobertura ni saldar desde el móvil.

## RF afectados

- `RF-GAS-01`, `RF-GAS-02`, `RF-GAS-04`, `RF-GAS-05`, `RF-GAS-06`, `RF-GAS-07` (sin filtros),
  `RF-GAS-12` a `RF-GAS-16`: llegan a la aplicación (alta, edición, borrado, detalle, cronología;
  reparto `EQUAL`, `CUSTOM`, `PERCENT`, `SHARES` y `EXCLUSIVE`).
- `RF-GAS-35`, `RF-GAS-36`: saldos y plan de pagos en la aplicación.
- `RF-GAS-37`, `RF-GAS-38`, `RF-GAS-39` (cancelar), `RF-GAS-41`: declarar, «Me han pagado»,
  confirmar, rechazar y cancelar, con conexión.
- `RF-GAS-56`: los cuatro widgets nativos («Saldo», «Pagos por confirmar», «Resumen del mes» y
  «Últimos gastos»).
- `RF-GAS-75` (v1): en parte. CA1, CA4 y CA5 sí; CA2 (ticket en cola) no; CA3 sin «Editar» en
  «Pendientes» (no existe en el núcleo).
- Ningún requisito cambia de prioridad; `02-gastos.md` §6.6 solo precisa el estado real.

## Alcance

- **Contrato y servidor: nada.** `expenses.create` ya era `offline: true` con `id` de cliente.
  Sin subir `API_REVISION`.
- **Dominio compartido:** `domain/expense-draft.ts` (puro): importe tecleado, validación del
  formulario y entrada de alta y de edición, sobre `previewSplit`, `parseAmount` y los límites
  del dominio. La aplicación no reimplementa ni reparto ni redondeo.
- **Aplicación, Gastos:**
  - Inicio: mi saldo, pagos por confirmar, «Nuevo gasto», cronología paginada con los gastos
    en cola arriba («Pendiente de enviar»), aviso de fallidos y enlaces a saldos y pagos.
  - Alta y edición en una pantalla: importe, descripción, fecha («Hoy», «Ayer» o
    `AAAA-MM-DD`), categoría, quién pagó, reparto con la parte de cada uno en vivo y
    «Faltan X» / «Te pasas X», etiquetas existentes y notas.
  - Detalle con partes, editar y borrar (según permisos, con conexión).
  - Saldos y plan, «Pagar», «Me han pagado», pendientes con confirmar, rechazar y cancelar;
    historial y detalle de un pago (la ruta del aviso push).
  - Rutas en la pila del hogar fuera de `(tabs)`, con la misma URL que la web.
- **Alta sin conexión:** SIEMPRE por la cola, también con conexión (un solo camino, como en
  Listas). Lo que se ve es la cronología en caché más las altas `PENDING`/`SENDING` de la cola
  (`data/pending-expenses.ts`, puro); el saldo no las suma (§6.6). Una `FAILED` deja de pintarse
  y aparece en «Pendientes». `onSent` mete el gasto confirmado en la caché de la cronología y del
  detalle antes de sacarlo de la cola. Abrir Gastos con conexión deja en caché miembros,
  perfiles, categorías, etiquetas y ajustes; sin ellos el alta sin conexión no se ofrece.
- **Núcleo de la aplicación:** «Pendientes» traduce también los errores del módulo
  (`<módulo>.errors.<CODE>`).
- **Pruebas de integración:** el servidor de pruebas siembra las categorías de sistema.

## Fuera de alcance

Queda para el siguiente cambio (punto 5 del encargo): foto del ticket con la cámara o la galería
adjunta al gasto, lectura OCR con revisión del desglose y reparto `ITEMIZED`, ticket en cola
(RF-GAS-75 CA2) y pantalla de cámara propia. También: presupuestos en la aplicación, filtros
de la cronología (llegan en `2026-12-11-app-gastos-filtros-y-resumen.md`), recurrencia, etiquetas
nuevas desde el formulario (llegan en ese mismo cambio), editar y anular pagos, «Editar» en «Pendientes», `flash-list`, selector de
fecha nativo y teclado numérico propio (módulos nativos nuevos).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Alta siempre por la cola, también con conexión (como Listas).
2. La edición y el borrado exigen conexión y la edición manda `expectedUpdatedAt`: un
   `EXPENSE_CONFLICT` se explica y ofrece recargar.
3. Fecha con «Hoy», «Ayer» o texto `AAAA-MM-DD` hasta que haya selector nativo.
4. En la aplicación no se crean etiquetas ni recurrencias (se hacen en la web). **Revisada el
   2026-12-11** (`2026-12-11-app-gastos-filtros-y-resumen.md`): la especificación manda (§6:
   crear una etiqueta al vuelo desde el formulario está en los dos clientes), así que la
   aplicación ya crea etiquetas desde el formulario, con conexión y sin pasar por la cola. Las
   recurrencias siguen en la web.
5. Cronología de 30 en 30, sin los pagos intercalados.
6. Lógica del formulario en `domain/expense-draft.ts`; la web la adoptará en otro cambio.

## Tareas

- [x] Dominio: `expense-draft.ts` con pruebas.
- [x] Aplicación: `data/` (cola, optimista, confirmación, permisos), componentes, pantallas,
  rutas, widgets y manifiesto.
- [x] Textos `expenses.app.*` y `expenses.outbox.*` en `es`.
- [x] Pruebas unitarias y de integración.
- [x] `docs/spec/02-gastos.md`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`.

## Verificación

- `jest-expo`: cronología con la cola encima, reversión de una `FAILED`, confirmación en la caché,
  permisos, formulario (céntimos, reparto que suma).
- `src/integration/expenses.int.test.ts` contra el servidor compilado: alta sin conexión que
  llega una vez (respuesta perdida y servidor apagado), saldos coherentes, `EXPENSE_CONFLICT`,
  miembro `LIMITED` sin permiso.
- `pnpm check`, `pnpm build`, `pnpm test:int`, `pnpm --filter @fogarr/mobile test:int` y
  `npx expo export --platform ios`.
- Manual en el simulador.

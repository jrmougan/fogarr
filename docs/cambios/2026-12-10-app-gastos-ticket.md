# Ticket de Gastos en la aplicación (tercer corte de la fase 4)

- **Estado:** aplicado (PR #40)

## Por qué

Faltaba el ticket en la aplicación: fotografiarlo sin cobertura, leerlo y repartirlo por
productos. Es el criterio de salida de la fase 4 (`05-clientes-y-api.md` §6.5).

## RF afectados

- `RF-GAS-21`: en la aplicación, cámara del sistema o galería (sin pantalla de cámara propia).
- `RF-GAS-24` a `RF-GAS-28`, `RF-GAS-31` a `RF-GAS-33`: llegan a la aplicación (con conexión).
- `RF-GAS-06`: el detalle enseña la imagen del ticket y el desglose.
- `RF-GAS-04`: un gasto `ITEMIZED` se edita en la aplicación.
- `RF-GAS-75` CA2: cambia. La foto queda en cola con su gasto y llega después de él, una sola
  vez; el OCR NO se lanza al recuperar la conexión ni hay «Ticket listo para revisar»: se lee
  después desde el detalle (`02-gastos.md` §6.6).

## Alcance

- **Contrato** (revisión 19, aditivo): `expenses.expenses.setReceipt` —
  `PUT …/expenses/expenses/{expenseId}/receipt`, `offline: true`, entrada
  `{ attachmentId, replacesAttachmentId }` (el adjunto que el cliente creía que había; `null`
  = ninguno), salida el gasto (sin secretos). Si el ticket ya es ese adjunto, devuelve el gasto
  sin tocar nada (repetible); si es otro distinto del esperado, 409 `RECEIPT_CONFLICT`.
  Permisos y estados, los de editar el gasto. `expenses.update` no sirve para la cola: no es
  `offline` y su repetición con `expectedUpdatedAt` falla tras el primer éxito.
- **Servidor**: `setExpenseReceipt`, en una transacción con el enlace del adjunto (rol
  `receipt`) y el evento `expenses.expense.updated`.
- **Aplicación, núcleo**: la subida encolada lleva datos de su destino (`target`); `waitFor` y
  `uploadNow` (la subida por la cola con la promesa de su resultado, para «Leer ticket»); los
  manifiestos aportan destinos (`outbox.purposes`); «Pendientes» traduce el error de un destino
  con el texto de su módulo; `<AuthorizedImage>` pide miniatura u original con la credencial en
  la cabecera y los guarda por servidor (se ven sin conexión una vez abiertos; se borran al
  desvincular).
- **Aplicación, Gastos**:
  - Sección «Ticket» del formulario (alta y edición, un solo componente): foto, «Leer ticket»
    (`useReceiptScan`), «Ticket detectado», desglose editable y asignación a personas
    (`useReceiptReview`), «Por líneas», suma, diferencia y «Usar la suma». Lo que se envía del
    ticket sale de `receiptSubmission` (`domain/receipt-draft.ts`, compartido).
  - Alta: el ticket ya subido (porque se leyó) va en `receipt.attachmentId`; si no, la subida
    se encola DESPUÉS del alta con destino `expenses.receipt`, que llama a `setReceipt`. Misma
    cola y mismo hogar: llegan en orden.
  - Detalle: miniatura, pantalla completa con zoom, desglose, hacer o cambiar la foto por la
    cola (también sin conexión), ticket pendiente con su foto local y «Leer ticket» (abre la
    edición y lee). Cronología: marca de ticket guardado o pendiente.

## Fuera de alcance

- Pantalla de cámara propia (`expo-camera`: linterna, guía de encuadre) y PDF.
- OCR automático al recuperar la conexión, «Ticket listo para revisar» y el ticket en cola sin
  gasto.
- «Editar» en «Pendientes» y lista virtualizada de líneas (`flash-list`).

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. El ticket sin conexión va SIEMPRE unido a un gasto. Sin OCR automático: gasta cuota y la
   revisión exige estar delante.
2. Si el alta falla, la subida llega igual, pero `setReceipt` responde 404 y la escritura queda
   `FAILED` (`RECEIPT_EXPENSE_MISSING`), visible y reintentable.
3. `setReceipt` compara con el adjunto esperado: si otra persona puso otro ticket mientras
   tanto, 409 `RECEIPT_CONFLICT` en «Pendientes» en vez de pisarlo.
4. «Leer ticket» sube la foto por la cola y espera; si la subida no sale a la primera, se
   retira de la cola y la foto queda en el formulario para guardarla o leerla después.
5. Las imágenes abiertas se guardan en la caché del sistema (que el sistema puede vaciar), sin
   límite propio de tamaño.
6. Gastos `ITEMIZED` editables en la aplicación (con conexión).

## Tareas

- [x] Contrato `setReceipt`, revisión 19, `openapi.json`, `CHANGES.md`.
- [x] Servicio y ruta con pruebas de integración.
- [x] Núcleo de la aplicación: destinos con datos, espera de una subida, imagen con credencial.
- [x] Gastos: datos puros (`pending-receipts`, `receiptSubmission`) con pruebas.
- [x] Gastos: sección del ticket, detalle, pantalla completa, cronología, textos `es`.
- [x] Integración: gasto + ticket sin conexión, OCR falso, ticket de otro hogar.
- [x] `docs/spec`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`.

## Verificación

- Servidor: `setReceipt` repetible, conflicto, adjunto ajeno 422, gasto ajeno 404, permisos.
- `jest-expo`: orden gasto → ticket, espera de la subida, ticket pendiente, entrada del ticket
  en céntimos y alta y edición `ITEMIZED`.
- `pnpm --filter @fogarr/mobile test:int`: gasto + ticket sin conexión con el servidor apagado
  a mitad (una fila de cada, vinculados); OCR contra un proveedor HTTP local falso; ticket de
  otro hogar → 404.
- Manual en el simulador (lo hace el mantenedor).

# Ticket de Gastos en la aplicación (tercer corte de la fase 4)

- **Estado:** propuesto

## Por qué

Gastos ya está en la aplicación salvo el ticket: no se puede fotografiar un ticket en la caja
sin cobertura, ni leerlo y repartirlo por productos desde el móvil. Es el criterio de salida de
la fase 4 (`05-clientes-y-api.md` §6.5) y lo último que falta para apagar killbill.

## RF afectados

- `RF-GAS-21`: en la aplicación, foto con la cámara del sistema o la galería (sin pantalla de
  cámara propia). CA4 en parte: sin conexión la foto queda en la cola; HEIC lo convierte ya
  `expo-image-manipulator`.
- `RF-GAS-24` a `RF-GAS-28`, `RF-GAS-31` a `RF-GAS-33`: llegan a la aplicación (con conexión).
- `RF-GAS-06`: el detalle enseña la imagen del ticket y el desglose.
- `RF-GAS-04`: un gasto `ITEMIZED` se edita en la aplicación.
- `RF-GAS-75` CA2: en parte. La foto queda en cola con el gasto y llega después de él, una sola
  vez; NO se lanza el OCR al recuperar la conexión ni hay «Ticket listo para revisar»: se lee
  después desde el detalle. CA2 cambia en `02-gastos.md` §6.6 para decirlo.

## Alcance

- **Contrato** (revisión 19, aditivo): `expenses.expenses.setReceipt` —
  `PUT …/expenses/expenses/{expenseId}/receipt`, `offline: true`, entrada
  `{ attachmentId, replacesAttachmentId }` (el adjunto que el cliente creía que había; `null`
  = ninguno), salida el gasto (sin secretos). Compara y sustituye: si el ticket ya es ese
  adjunto devuelve el gasto sin tocar nada (repetible); si es otro distinto del esperado, 409
  `RECEIPT_CONFLICT`. Permisos y estados, los de editar el gasto. `expenses.update` no sirve
  para la cola: no es `offline` y una repetición con `expectedUpdatedAt` falla tras el primer
  éxito.
- **Servidor**: servicio `setExpenseReceipt` en la misma transacción que el enlace del adjunto
  con rol `receipt` y el evento `expenses.expense.updated`.
- **Aplicación, núcleo**:
  - La cola admite un destino con datos (`purposeData`) y `enqueueUploadAndWait` (la subida
    por la cola con la promesa de su resultado, para «Leer ticket»).
  - Los manifiestos aportan destinos de subida (`outbox.purposes`).
  - «Pendientes» traduce el error de un destino con el texto de su módulo.
  - `<AuthorizedImage>`: miniatura y original de un adjunto con la credencial en la cabecera,
    guardados en la caché del dispositivo por servidor (se ven sin conexión una vez abiertos;
    se borran al desvincular).
- **Aplicación, Gastos**:
  - Sección «Ticket» del formulario (alta y edición, un solo componente): hacer foto o
    elegirla, «Leer ticket» (`useReceiptScan`), «Ticket detectado», desglose editable y
    asignación a personas (`useReceiptReview`), «Por líneas», suma, diferencia y «Usar la
    suma».
  - Alta: con el ticket ya subido (porque se leyó), va en `receipt.attachmentId` del alta; si
    no, se encola DESPUÉS del alta la subida con destino `expenses.receipt`, que llama a
    `setReceipt`. Misma cola y mismo hogar: llegan en orden.
  - Detalle: miniatura, pantalla completa, desglose, «Añadir foto del ticket» / «Cambiar
    foto» por la cola (también sin conexión), ticket pendiente con su foto local y «Leer
    ticket» (abre la edición y lee).
  - Cronología: marca de ticket y «Ticket pendiente».
  - Precarga del estado del OCR al abrir Gastos.

## Fuera de alcance

- Pantalla de cámara propia (`expo-camera`: linterna, guía de encuadre).
- OCR automático al recuperar la conexión, «Ticket listo para revisar» y el ticket en cola sin
  gasto (`receipts.scan` encolado).
- «Editar» en «Pendientes».
- Lista virtualizada de líneas (`flash-list`).
- PDF.

## Decisiones pendientes de confirmar

1. El ticket sin conexión va SIEMPRE unido a un gasto. No hay «Ticket pendiente» suelto ni OCR
   automático: el OCR gasta cuota y la revisión exige estar delante.
2. Orden gasto → ticket. Si el alta falla, la subida llega igual, pero `setReceipt` responde
   404 y la escritura queda `FAILED` (`RECEIPT_EXPENSE_MISSING`), visible y reintentable.
   Reintentar tras arreglar el alta vincula el MISMO adjunto (la clave repite la subida)
   mientras la purga de 24 h no lo haya borrado.
3. `setReceipt` compara con el adjunto esperado: si otra persona puso otro ticket mientras
   tanto, 409 `RECEIPT_CONFLICT` en «Pendientes» en vez de pisarlo.
4. «Leer ticket» sube la foto por la cola y espera; si la subida no sale a la primera, se
   retira de la cola y la foto queda en el formulario para guardarla o leerla después.
5. Las imágenes abiertas se guardan en la caché del sistema (que el sistema puede vaciar), sin
   límite propio de tamaño.
6. Gastos `ITEMIZED` editables en la aplicación (con conexión).

## Tareas

- [ ] Contrato `setReceipt`, revisión 19, `openapi.json`, `CHANGES.md`.
- [ ] Servicio y ruta con pruebas de integración.
- [ ] Núcleo de la aplicación: destinos con datos, espera de una subida, imagen con credencial.
- [ ] Gastos: datos puros (`pending-receipts`, entrada del ticket) con pruebas.
- [ ] Gastos: sección del ticket, detalle, pantalla completa, cronología, textos `es`.
- [ ] Integración: gasto + ticket sin conexión, OCR falso, ticket de otro hogar.
- [ ] `docs/spec`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`.

## Verificación

- Servidor: `setReceipt` repetible, conflicto, adjunto ajeno 422, gasto ajeno 404, permisos.
- `jest-expo`: orden gasto → ticket, espera de la subida, ticket pendiente en la cronología y
  el detalle, entrada del ticket en céntimos y vista previa `ITEMIZED`.
- `pnpm --filter @fogarr/mobile test:int`: gasto + ticket sin conexión con el servidor
  apagado a mitad (una fila de cada, vinculados); OCR contra un proveedor HTTP local falso;
  ticket de otro hogar → 404.
- `pnpm check`, `pnpm build`, `pnpm test:int`, `pnpm test:e2e`, `npx expo export --platform ios`.
- Manual en el simulador (lo hace el mantenedor).

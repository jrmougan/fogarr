# Ticket sin conexión: lectura en segundo plano y aviso para revisarlo

- **Estado:** aplicado (PR #41)

## Por qué

El mantenedor decidió el 2026-12-10 que, al recuperar la conexión, el ticket fotografiado sin
cobertura se lea solo y se avise para revisarlo. Es el criterio de salida de la fase 4
(`05-clientes-y-api.md` §6.5). Hoy la foto llega y se vincula, pero hay que leerla a mano.

## RF afectados

- `RF-GAS-75` CA2: vuelve a lo decidido (OCR al llegar y aviso «Ticket listo para revisar»); se
  quita su «PENDIENTE DE CONFIRMAR» y se reescriben `02-gastos.md` §6.6 (pasos 2–5) y §8.4.
- `RF-GAS-22`, `RF-GAS-24`, `RF-GAS-29`, `RF-GAS-30`: la misma lectura, lanzada por el servidor.
- `RF-GAS-60`: dos tipos de aviso nuevos (sin cambiar su prioridad).
- `RF-GAS-77` (futuro) no cambia: el OCR síncrono sigue siendo el normal.

## Alcance

- **Contrato** (revisión 20, aditivo):
  - `setReceipt` admite `scanInBackground?: boolean`. La aplicación lo pone solo para una foto sin
    leer hecha sin conexión, o con conexión según el sistema pero cuyo envío tuvo que esperar
    en la cola; lo decide AL ENVIAR `setReceipt` (marca `waited` de la cola local).
  - El gasto trae `pendingReceiptReview: { scanId, status, createdAt } | null` (solo al leer UN
    gasto y solo para quien hizo la foto).
  - `expenses.receipts.dismissReview` (`POST …/receipt-scans/{scanId}/dismiss`): «Descartar»;
    repetible.
  - Entidad `receiptReview` (id = gasto, `href` `/expenses/{id}/review`) y evento
    `expenses.receiptScan.requested` (sin auditoría).
- **Esquema**: `expenses_receipt_scan_request` (gasto, adjunto, quién lo pidió, estado
  `PENDING|READING|DONE|SKIPPED`, motivo, lectura, intentos, revisión); única por
  `("householdId", "expenseId", "attachmentId")`.
- **Servidor**:
  - `setReceipt` con la marca, el OCR configurado, un adjunto nuevo y sin lectura previa de ese
    adjunto crea la solicitud y emite el evento en SU transacción.
  - Gastos consume su propio evento: la entrega es un trabajo de la cola
    (`event.expenses.receiptScan.requested.expenses`, tres reintentos). El manejador reclama la
    solicitud, comprueba que el gasto sigue con ese ticket y que quien la pidió sigue en el
    hogar, consume la cuota de `receipts.scan` (por usuario y por hogar) y llama a la cadena de
    proveedores fuera de cualquier transacción. Después, en una transacción, guarda la lectura,
    cierra la solicitud y avisa con `notifyFrom` (`dedupeKey` por solicitud).
  - Núcleo: `openStreamForJob` en `@/core/attachments`, para leer un adjunto del hogar sin
    miembro (el manejador ya comprobó que es el ticket del gasto).
  - Guardar el gasto con esa lectura (`receipt.scanId`) o descartarla cierra la revisión.
- **Aplicación**: la marca en la subida encolada sin conexión; «Ticket leído: revisar» en el
  detalle; pantalla `…/{expenseId}/review` (la del aviso), que abre la edición con la lectura
  guardada (`receipts.getScan`, sin llamar al proveedor) en «Ticket detectado».
- **Web**: el mismo indicador en el detalle y la ruta `…/{expenseId}/review`.

## Fuera de alcance

- El ticket en cola SIN gasto (`receipts.scan` encolado) y «Editar» en «Pendientes».
- Avisar a un administrador del OCR degradado (RF-GAS-60) y preferencias de aviso.

## Decisiones conservadoras (confirmadas el 2026-12-18)

1. Solo se lee sola la foto sin leer hecha SIN conexión o cuyo envío no salió a la primera
   (la cola marca `waited` si una escritura falla de forma pasajera o espera detrás de otra:
   `expo-network` puede decir «conectado» con el servidor inalcanzable). Con envío a la
   primera, no. (Ajustado tras probarlo en el simulador.)
2. Si la lectura falla (`FAILED`, `EMPTY` o cuota agotada) se avisa una vez «No se ha podido
   leer el ticket» y el aviso abre el detalle, donde sigue «Leer ticket». Sin reintento
   posterior por cuota.
3. Sin aviso cuando el ticket ya no es el del gasto, el gasto se borró, quien hizo la foto ya
   no es miembro, el hogar no está `ACTIVE` o el OCR dejó de estar configurado.
4. El aviso lleva la descripción del gasto (escrita por el usuario), nunca el comercio, las
   líneas ni importes; con `FOGARR_PUSH_CONTENT=generic` el push sigue siendo genérico.
5. La revisión la ve solo quien hizo la foto; la lectura se guarda sin gasto hasta que se usa.
6. Una solicitud que se quedó leyendo (proceso caído) se reclama a los 2 minutos.

## Tareas

- [x] Migración, tipos y contrato (revisión 20, `openapi.json`, `CHANGES.md`).
- [x] Servidor: solicitud, manejador, cierre de la revisión y pruebas de integración.
- [x] Hook compartido: mostrar una lectura guardada.
- [x] Aplicación: marca, indicador, pantalla de revisión, textos y pruebas.
- [x] Web: indicador y ruta de revisión.
- [x] `docs/spec`, `05-clientes-y-api.md`, `AGENTS.md`, `CHANGELOG.md`.

## Verificación

- `pnpm test:int`: setReceipt desde la cola → trabajo → lectura → un aviso con su ruta;
  repetición sin segunda lectura ni segundo aviso; ticket sustituido o gasto borrado; fallo del
  proveedor; sin OCR; aislamiento entre hogares.
- `jest-expo` y `pnpm --filter @fogarr/mobile test:int` (servidor con `FOGARR_WORKER=inline`):
  gasto + ticket sin conexión → lectura en segundo plano → aviso → revisión con la lectura.
- Manual en el simulador (lo hace el mantenedor).

# Gastos: ticket, OCR y reparto por líneas

- **Estado:** aplicado (PR #29)

## Por qué

Gastos reparte ya por importes, porcentajes y pesos, pero no por productos: la compra de la semana, donde cada uno lleva cosas suyas, hay que calcularla a mano. Falta además lo que más se usaba en killbill: fotografiar el ticket y que el servidor lo lea. Sin este corte no se puede apagar killbill.

## RF afectados

- `RF-GAS-21` a `RF-GAS-29` y `RF-GAS-31` a `RF-GAS-33`: se implementan en el servidor y en la web (lo de la aplicación —cámara nativa, HEIC, cola sin conexión— queda fuera).
- `RF-GAS-30`: se implementa el registro (CA1); CA2 es v1 y no entra.
- `RF-GAS-04`, `RF-GAS-05` CA2, `RF-GAS-06`, `RF-GAS-07` y `RF-GAS-17`: se completa lo que quedó a medias (líneas e imagen del ticket, «Con ticket», `ITEMIZED`).
- `RF-GAS-22`, `RF-GAS-28`, `RF-GAS-29` y `RF-GAS-30`: se precisan en `docs/spec/02-gastos.md` (presupuesto total de la cadena, cancelación, variables de los límites, purga de la respuesta original).

## Alcance

- **Esquema** (`expenses/0005_receipts`): `expenses_expense.receiptAttachmentId`, `expenses_receipt_line_item`, `expenses_receipt_line_assignee` y `expenses_receipt_scan`, con claves compuestas y política RLS.
- **Contrato** (revisión 14, aditivo): `expenses.receiptLines`, `receipts.scan` (`offline: true`), `receipts.getScan`, `receipts.ocrStatus`; `receipt` en `expenses.create` y `.update`; `ITEMIZED` como estrategia de entrada; filtro `hasReceipt`.
- **Dominio**: reparto por líneas con prorrateo de la diferencia, validación de la respuesta del modelo (vallas, reparación de truncado, límites) y conversión de decimales a céntimos sin `float`.
- **Servidor**: puerto `ReceiptOcrProvider` con `gemini`, `openrouter` y `openai-compatible`, cadena con respaldo, tiempos máximos, cancelación, límites por usuario y por hogar y trazabilidad. Las claves viven en un tipo `Secret` que no se puede serializar.
- **Web**: un único componente de ticket para el alta y la edición, el desglose en el detalle y el filtro «Con ticket».
- **Entorno**: tres variables nuevas (`FOGARR_OCR_TIMEOUT_MS`, `FOGARR_OCR_USER_LIMIT`, `FOGARR_OCR_HOUSEHOLD_LIMIT`). Un proveedor listado sin su configuración impide arrancar.
- **Núcleo**: todo 429 de la API con `data.retryAfterSeconds` lleva ahora la cabecera `Retry-After`.

## Fuera de alcance

- La aplicación (`apps/mobile` no se toca): cámara nativa, HEIC y «Ticket pendiente» (`RF-GAS-75`).
- `RF-GAS-30` CA2 (aviso de salud del proveedor) y `RF-GAS-77`: v1.
- El SDK `@google/genai` del catálogo: no está instalado; Gemini se llama por HTTP directo.

## Decisiones

Confirmadas por el mantenedor: la lectura es síncrona y se espera en pantalla; límites de 100 lecturas al día por hogar y 10 cada 5 minutos por usuario, configurables; la diferencia entre líneas e importe se prorratea.

**Pendientes de confirmar** (se ha tomado la opción conservadora):

1. La cadena entera tiene un presupuesto de 55 s, por debajo de los 60 s de espera: un proveedor que empieza tarde recibe solo el tiempo que queda.
2. Una lectura cancelada por el cliente no guarda nada, pero sí ha consumido cuota (llegó al proveedor).
3. La respuesta original se borra a los 30 días de forma oportunista, al hacer otra lectura en el mismo hogar: no hay trabajo programado porque falta `forEachHousehold`. Un hogar que deja de leer tickets la conserva hasta entonces.
4. Los datos de una lectura (`receipts.getScan`) solo los ve quien la hizo o un administrador; el proveedor y el modelo, en el detalle del gasto, solo un administrador.
5. `openai-compatible` admite una URL base `http://` (redes locales) y no sigue redirecciones.
6. Pregunta 18 de la especificación (purga a las 24 h de los tickets en cola): es de la aplicación; en el servidor se aplica lo escrito, el núcleo purga el adjunto sin enlace a las 24 h.

## Tareas

- [x] Dominio con pruebas: `receipt.ts`, `receipt-scan.ts`, `receipt-draft.ts` y vectores.
- [x] Migración `expenses/0005_receipts` y tipos de la base de datos.
- [x] Contrato, revisión 14 y `openapi.json`.
- [x] Proveedores, cadena, límites y servicio de lecturas, con pruebas sin red.
- [x] Líneas e imagen del ticket en el alta, la edición, el detalle y el listado.
- [x] *Hooks* `useOcrStatus`, `useReceiptScan`, `useReceiptReview` y `useReceiptLines`.
- [x] Web y textos en `es`.
- [x] Pruebas de integración y de extremo a extremo con un proveedor HTTP local.
- [x] Documentación: especificación, variables de entorno, `AGENTS.md`, `CHANGELOG.md`, `CHANGES.md` y `README.md` del módulo.

## Verificación

- Pruebas que citan cada `RF-GAS-nn`: dominio (`packages/modules/expenses/src/domain`), proveedores (`apps/server/src/modules/expenses/server/ocr/ocr.test.ts`), integración (`apps/server/src/expenses-receipts.int.test.ts`, batería de aislamiento de `households.int.test.ts`) y web (`apps/web/e2e/expenses/receipts.spec.ts`, escritorio y móvil).
- Ninguna prueba llama a un proveedor real: el servidor se configura con `openai-compatible` apuntando a un servidor HTTP que levanta la propia prueba. No hay proveedor «de prueba» dentro del servidor.
- `pnpm check`, `pnpm build`, `pnpm db:types:check`, `pnpm test:int` y `pnpm test:e2e`.
- **Sin verificar**: ningún proveedor real (Gemini, OpenRouter, Ollama); la cancelación por desconexión con un socket real; una foto de 12 MB de un móvil.

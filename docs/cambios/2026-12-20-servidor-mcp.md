# Servidor MCP con herramientas de Gastos y Listas

- **Estado:** propuesto

## Por qué

Los agentes que hoy usan killbill dejarían de funcionar al apagarlo: `0008` dejó el servidor MCP
para v1. El mantenedor ha decidido adelantarlo (2026-12-20): paridad con los agentes de killbill
antes de los módulos nuevos, y que cada módulo nuevo nazca ya con sus herramientas.

## RF afectados

- `RF-NUC-143`: se implementa.
- `RF-NUC-144`: se implementa, con los importes en céntimos (véase «Decisiones»).
- `RF-NUC-145`: se implementan `core_ping`, `core_list_households` y `core_get_household`.
- `RF-NUC-147`: se implementa.
- `RF-NUC-148`: se implementa.
- `RF-NUC-140`: se completa con el fragmento de configuración MCP.
- `RF-GAS-58`: se implementa.
- `RF-LIS-31`: se implementa.

## Alcance

- Servidor: `/api/mcp` en el mismo proceso (`@/core/mcp`), con el SDK del catálogo, sin estado y
  solo con claves de API. Catálogo con las herramientas del núcleo y las que cada módulo declara
  en `providers.mcp` con `defineMcpTool`: datos, no código que registra. El núcleo aplica a todas
  la misma cadena: entrada, hogar, módulo, permiso, idempotencia, errores e importes.
- 15 herramientas de Gastos y 9 de Listas, sobre los mismos servicios que la API.
- Límite de 120 peticiones por minuto y clave, compartido por la API REST y MCP.
- Web: configuración MCP lista para copiar al crear una clave.
- Sin migración y sin cambios en el contrato de `/api/v1`: `API_REVISION` no sube.

## Decisiones

Conservadoras, pendientes de confirmar:

1. **Importes en céntimos enteros** (`amountCents`) más su texto (`amountFormatted`), como pide el
   encargo; la especificación dice euros con decimales.
2. Las altas (gasto, pago, lista, elementos, lectura de ticket) **exigen** `idempotencyKey`; en el
   resto de escrituras es opcional. Vale 30 días, como en la API. Una lectura de ticket fallida
   cuenta como respuesta: para leerlo otra vez hace falta otra clave.
3. Se rechazan los argumentos desconocidos: un agente que escriba `amount` recibe un error en vez
   de un gasto mal apuntado.
4. Un cliente que envíe un `Origin` ajeno recibe 403, y los lotes JSON-RPC, 400.
5. El ticket va anidado (`receipt: { attachmentId, scanId, lines }`), como en la API, y no con un
   `receiptAttachmentId` suelto.
6. La configuración de la web incluye la clave y solo se ve una vez, como ella.

## Fuera de alcance

- Recursos y plantillas (`RF-NUC-146`), claves de solo lectura (`RF-NUC-141`) y OAuth
  (`RF-NUC-150`).
- `core_list_reminders`, `core_create_reminder`, `core_complete_reminder`, `core_list_calendar` y
  `core_search`: dependen de servicios del núcleo que no existen.
- La aplicación móvil no usa MCP.

## Tareas

- [x] Núcleo: manejador, catálogo, herramientas del núcleo y límite por clave
- [x] Herramientas de Gastos
- [x] Herramientas de Listas, con alta en bloque
- [x] Configuración MCP en `/account/api-keys`
- [x] Documentación, tamaño de la imagen y memoria

## Verificación

- `mcp.int.test.ts`, `mcp-expenses.int.test.ts` y `mcp-lists.int.test.ts`: cada herramienta con el
  cliente del SDK contra PostgreSQL; cada fichero falla si queda alguna sin ejecutar. Incluyen
  hogar ajeno, clave limitada, rol sin permiso, módulo desactivado y reintentos.
- `api-keys.spec.ts` (Playwright): la configuración copiada de la web funciona tal cual.
- `pnpm check`, `pnpm build`, `pnpm test:int` e `image:check`.

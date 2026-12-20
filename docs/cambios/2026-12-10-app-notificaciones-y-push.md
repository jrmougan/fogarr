# Avisos push nativos y bandeja en la aplicación

- **Estado:** aplicado (PR #35)

## Por qué

La aplicación empareja, pero no avisa de nada: la bandeja solo existe en la web y el canal
`PUSH` de `core_notification` nunca pasa de `SKIPPED`. La fase 3 cierra la carcasa con el
push nativo (contenido genérico por defecto, `0008` punto 7) y la bandeja en el móvil.

## RF afectados

- `RF-NUC-91`: se implementan (a)–(d); de (e), el aviso de prueba en la API y la aplicación
  (no el botón de la web); (f) no. Precisiones en `docs/spec/01-nucleo.md` §3.10 y §9.3.
- `RF-NUC-90`: la bandeja llega a la aplicación (campana, contador, marcar).
- `RF-NUC-96`: el aviso push respeta la deduplicación y la exclusión del autor.
- `RF-NUC-156`, `RF-NUC-157`: desvincular o revocar borra el *token* (ya lo hacía el servidor; ahora con pruebas).

## Alcance

- **Contrato** (revisión 18, aditivo): `devices.setPushToken`, `devices.clearPushToken`
  (solo credencial de dispositivo) y `devices.testPush`. `meta.features.push` anuncia el
  valor real de `FOGARR_PUSH`.
- **Esquema** (`core/0008_push_delivery`): `pushAttempts` y `pushNextAttemptAt` en
  `core_notification` con índice parcial de pendientes; tabla global `core_push_ticket`
  (recibos por consultar, sin contenido).
- **Servidor**: adaptador propio de Expo sobre `fetch` (plazo de 15 s, `redirect: "error"`,
  respuesta acotada a 1 MiB, URL fija en el código, errores saneados); trabajos
  `core.notifications.deliver`, `.receipts` y `.testPush`, solo con `FOGARR_PUSH=expo`.
  Contenido genérico o `full`; `data: { notificationId, path }` con ids opacos.
- **Aplicación**: permiso una vez tras emparejar, *token* de Expo (sin guardarlo) que se
  renueva si cambia, «Avisos en este dispositivo» (activar, desactivar, aviso de prueba),
  apertura de un aviso tocado y bandeja con campana, contador y punto en el selector.
- **Documentación**: `01-nucleo.md`, `01-stack.md`, `03-tenancy-y-seguridad.md`,
  `05-clientes-y-api.md`, `README.md`, `.env.example`, `AGENTS.md`, `CHANGELOG.md` y
  `packages/api/CHANGES.md`.

## Fuera de alcance

Correo (RF-NUC-92), preferencias (RF-NUC-94), horas de silencio, avisos nuevos de los
módulos, tiempo real, cola sin conexión, `FOGARR_PUSH_EXPO_ACCESS_TOKEN`, el botón de prueba
en `/account/devices` y las explicaciones de `/admin/settings`. Configurar EAS, FCM o APNs:
no hay cuentas, así que ningún aviso llega a un móvil real.

## Decisiones confirmadas el 2026-12-20

Se tomó la opción conservadora en cada una:

1. Adaptador propio en lugar de `expo-server-sdk` (que sigue en el catálogo sin usarse):
   garantiza plazo, sin redirecciones y respuesta acotada.
2. Sin variable para cambiar la URL de Expo: las pruebas inyectan el `fetch` falso
   (`configurePush`); la de la aplicación corre sin trabajador y el e2e con `FOGARR_PUSH=off`.
3. Reintentos por notificación en columnas (5 intentos, 30 s × 4ⁿ⁻¹ o `Retry-After`); los
   avisos con más de 24 h sin enviar pasan a `FAILED`.
4. `core.notifications.deliver` se lanza tras cada `notify()` y, de respaldo, cada minuto.
5. Solo queda `PENDING` quien tiene un dispositivo con *token*; el acceso al módulo se
   vuelve a comprobar al enviar.
6. El mismo *token* registrado en otro dispositivo se borra del anterior.
7. Con `FOGARR_PUSH=off`, `setPushToken` y `testPush` responden 403 `FEATURE_DISABLED`;
   `clearPushToken` funciona siempre.
8. El aviso de prueba lleva `data: {}` y título «fogarr»; 5 cada 10 minutos por usuario.
9. La aplicación pide el permiso una sola vez por emparejamiento; el proyecto de EAS se fija
   al compilar con `EAS_PROJECT_ID` (público) y, sin él, los avisos «no están disponibles».

## Tareas

- [x] Migración `0008_push_delivery`, `tables.ts` y `schema.ts` regenerado.
- [x] Contrato, `API_REVISION = 18`, `openapi.json` y `CHANGES.md`.
- [x] Adaptador HTTP y de Expo con pruebas unitarias (lotes de 100, errores por aviso,
      `DeviceNotRegistered`, 429/5xx, recibos, sin redirecciones).
- [x] `notify()` con `PENDING`, trabajos de entrega, recibos y prueba; `devices.*`.
- [x] Pruebas de integración del servidor (`push.int.test.ts`).
- [x] Hook compartido `useTestPush`.
- [x] Aplicación: `core/push`, `core/notifications`, bandeja, campana, tarjeta de avisos,
      plugin de `expo-notifications`, con pruebas unitarias y de integración.
- [x] Documentación y `FOGARR_PUSH=off` en el e2e.

## Verificación

- Pruebas que citan `RF-NUC-91`, `RF-NUC-90` y `RF-NUC-96`: `apps/server/src/push.int.test.ts`,
  `apps/server/src/core/notifications/push/expo.test.ts`, `apps/mobile/src/core/push/*.test.ts`,
  `apps/mobile/src/core/notifications/inbox.test.ts` y
  `apps/mobile/src/integration/devices.int.test.ts`. Ninguna llama a Expo ni necesita red.
- `pnpm check`, `pnpm build`, `pnpm db:types:check`, `pnpm test:int`,
  `pnpm --filter @fogarr/mobile test:int`, `pnpm test:e2e` y los dos comandos de
  empaquetado de la aplicación del CI.
- Manual, pendiente de cuentas: un aviso real en Android y en iPhone.

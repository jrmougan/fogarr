# Notificaciones dentro de la aplicación (canal `IN_APP`), en servidor y web

- **Estado:** aplicado (PR #23)

## Por qué

Noveno cambio de la fase 1. `core_notification` existía sin servicio que la escribiera ni
ruta que la leyera, la cabecera de la web no tenía campana y quien administra un hogar no
se enteraba de que alguien se había unido. Sin `notify()` los módulos no pueden avisar.

## RF afectados

- RF-NUC-90: se implementa en servidor y web (no en la aplicación).
- RF-NUC-96: se implementa.
- RF-NUC-63: se añade la campana con contador; la búsqueda sigue pendiente.
- RF-NUC-48: se añade el aviso a `OWNER` y `ADMIN`; vale también para RF-NUC-10.
- RF-NUC-32, RF-NUC-36 y RF-NUC-58: solo su criterio sobre notificaciones.
- RF-NUC-91, RF-NUC-92 y RF-NUC-94: no entran (v1). RF-NUC-93 y RF-NUC-95: futuro.
- RF-NUC-27, RF-NUC-81 y RF-NUC-134: sus avisos no entran (su causa no existe).
- RF-NUC-37, RF-NUC-38 y RF-NUC-39: no piden notificación; no se inventa ninguna.

## Decisiones conservadoras, confirmadas el 2026-12-20

Se continuó sin revisión previa:

- [x] **Ruta `notifications.unreadCount` y campo `hasUnreadNotifications` en
  `households.list`** (ampliación A24): la especificación pedía el contador y el punto del
  selector, pero su API no decía de dónde salían.
- [x] **La campana es un enlace a `/h/{id}/notifications`**, no una hoja desplegable, y se
  refresca por sondeo (60 s y al volver a la ventana): no hay tiempo real.
- [x] **Los nombres no se guardan**: el parámetro `{ member: id }` se resuelve al leer, como
  en la actividad (`0010`, punto 5). Amplía el tipo de `params` de arquitectura.
- [x] **La retención de 90 días va en `core.maintenance.cleanup`**: `core.activity.prune`
  no existe y la retención de la actividad es v1.

Además: el texto se traduce al idioma de la petición (`Accept-Language`), no a
`User.locale`; el aviso de RF-NUC-48 se escribe con `notify()` en la transacción de la
unión y no como suscripción al bus (los suscriptores del bus son módulos); con
destinatarios explícitos el autor sí puede recibir; marcar con un `id` ajeno responde 404
y no marca ninguno.

## Alcance

- **Contrato** (aditivo, `API_REVISION` 9): `core.notifications.list`, `.unreadCount`,
  `.get` y `.markRead` bajo `H/notifications`, con `core.notification.read`;
  `hasUnreadNotifications` opcional en `households.list`.
- **Esquema**: ninguna migración. `core_notification`, su índice único parcial y su
  política RLS ya estaban en `core/0001_init` y `core/0002_household_rls`.
- **Paquete compartido**: permiso `core.notification.read` (rol mínimo `GUEST`), esquemas,
  *hooks* `useNotifications`, `useUnreadNotificationCount` y `useMarkNotificationsRead`, y
  textos `core.notifications.*` (`es` completo; `gl`, el aviso).
- **Servidor**: `@/core/notifications` (`notify`, `notifyFrom`, bandeja, contador, marcado,
  hogares con pendientes y retención). El canje y el registro con invitación avisan a
  `OWNER` y `ADMIN`.
- **Web**: campana en la cabecera del hogar, página de la bandeja y punto en el selector.
- **Garantías**: atómico con la escritura; una fila por destinatario activo con cuenta;
  `dedupeKey` no duplica ni con llamadas simultáneas; bandeja propia (lo ajeno, 404); sin
  acceso al módulo no se recibe ni se ve; se guardan claves y parámetros, nunca texto.

## Fuera de alcance

- Push, correo, preferencias, resumen, horas de silencio y `core.notifications.deliver`.
- Tiempo real (SSE), recordatorios y `apps/mobile`.
- `entities.resolve` (RF-NUC-164): la ruta de destino sale del `href` del descriptor.
- Avisos de los módulos: ninguno llama todavía a `notify()`.

## Tareas

- [x] Permiso, esquemas y contrato; revisión 9, `openapi.json` y `CHANGES.md`.
- [x] `@/core/notifications` y sus manejadores.
- [x] Aviso de RF-NUC-48 en la transacción de la unión.
- [x] Retención en `core.maintenance.cleanup`.
- [x] *Hooks*, campana, bandeja, ruta y punto del selector.
- [x] Pruebas de integración y e2e.
- [x] `docs/spec`, `docs/arquitectura`, `AGENTS.md` y `CHANGELOG.md`.

## Verificación

- `apps/server/src/notifications.int.test.ts` (PostgreSQL real, arranque real y API):
  aviso de la unión y del registro, texto traducido, paginación, bandeja propia (404
  idéntico), hogar ajeno, Bearer de dispositivo, `dedupeKey` con llamadas simultáneas,
  transacción deshecha, acceso por módulo, selector, claves i18n y secretos, hogar
  archivado y retención.
- `apps/web/e2e/core/notifications.spec.ts`: campana, contador, bandeja, enlace y «Marcar
  todo como leído», en escritorio y móvil.
- `pnpm check`, `pnpm build`, `pnpm db:migrate`, `pnpm db:types:check`, `pnpm test:int` y
  `pnpm test:e2e`.

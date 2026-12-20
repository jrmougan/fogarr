# Dispositivos: emparejamiento y credenciales (servidor y web)

- **Estado:** aplicado (PR #21)

## Por qué

Séptimo cambio de la fase 1. La aplicación móvil se empareja con el servidor y recibe una
credencial revocable. Hoy `resolveActor` rechaza todo `Authorization: Bearer`. Sin esto la
fase 3 no puede empezar.

## RF afectados

- RF-NUC-153: se implementa la parte del servidor y de la web (página `/pair`, creación y canje).
- RF-NUC-154: se implementa la parte del servidor y de la web (código QR y canje).
- RF-NUC-155: se implementa en el servidor; se concreta el historial de *tokens* de refresco.
- RF-NUC-156: parcial; lista, revocación e historial escrito. Sin correo, sin pantalla del historial ni administrador.
- RF-NUC-157: solo la parte del servidor (401 `DEVICE_REVOKED` y borrado del *token* push).
- RF-NUC-158: se implementa la parte del servidor.
- RF-NUC-151: se completa con pruebas; `meta` anuncia además si se puede emparejar.
- RF-NUC-13: se cierra la casilla de dispositivos; cambia qué pasa al restablecer.
- RF-NUC-67: parcial; sección «Dispositivos» de `/account`.
- RNF-NUC-02: parcial; credenciales de dispositivo, rotación, reutilización y límites.
- RF-NUC-152 y RF-NUC-159: no entran (aplicación, v1). RF-NUC-14 y RF-NUC-18: no entran (v1).

## Decisiones conservadoras, confirmadas el 2026-12-20

Se aplica sin revisión previa; donde la especificación no decide se toma lo más prudente:

- **Restablecer la contraseña desvincula todos los dispositivos**, igual que cierra todas
  las sesiones. Cambiarla los desvincula salvo que se desmarque la casilla (si la petición
  no dice nada, también).
- **Un código QR nuevo anula los anteriores sin canjear del mismo usuario**: solo vale el
  que está en pantalla. Crear códigos: 30 por usuario cada 10 minutos.
- **El código del flujo A es largo** (256 bits; nadie lo teclea); el del QR, 8 caracteres.
- **Un canje con verificador PKCE incorrecto o ausente quema el código.**
- **Renovación**: 30 por IP cada 10 minutos. Dentro de los 60 segundos de gracia se emite
  un par nuevo y vale la última respuesta. `FOGARR_DEVICE_PAIRING=off` no impide renovar.
- **Bearer fallido**: 20 por IP cada 5 minutos; después, 429. Un *token* válido no se bloquea.
- **Usuario desactivado**: su dispositivo queda revocado en la primera petición.
- **Reutilización** (cambiada: `RF-NUC-172`): queda en el historial de seguridad; no hay aún notificaciones.

## Alcance

- **Contrato** (aditivo, `API_REVISION` 7): `devices.createPairing`, `devices.token`,
  `devices.list`, `devices.remove` y `devices.removeCurrent`; `me.changePassword` admite
  `revokeDevices` y devuelve `revokedDevices`; `meta.features.devicePairing`. Errores
  nuevos: `PAIRING_CODE_INVALID` y `FEATURE_DISABLED`.
- **Esquema**: migración `core/0004`, tabla `core_device_refresh_history` (hashes de los
  *tokens* de refresco retirados, para reconocer cualquiera más antiguo que el anterior).
  Es global: sin política RLS.
- **Servidor**: `@/core/devices` (códigos, PKCE S256, canje atómico, *tokens* opacos
  guardados como sha256, rotación con gracia, reutilización, revocación, historial de
  seguridad). `resolveActor` acepta `fgd_a_…` y sigue rechazando `fgr_…`; con cabecera
  `Authorization` la cookie se ignora. Crear códigos, cambiar la contraseña y el resto de
  la seguridad de la cuenta siguen exigiendo sesión web. La limpieza horaria borra códigos
  vencidos y revoca dispositivos con 90 días sin uso.
- **Web**: `/pair` (consentimiento; destino fijo `fogarr://pair`), `/account/devices`
  (lista, revocar, «Añadir dispositivo» con QR y código) y la casilla en `/account/security`.
  El QR se dibuja como SVG con `uqr` 0.1.3 (sin dependencias; no inyecta estilos).
- **Documentación**: `AGENTS.md`, `CHANGELOG.md`, `CHANGES.md`, arquitectura y `docs/spec`.

## Fuera de alcance

- `apps/mobile`: no se toca; las pruebas de integración hacen de aplicación.
- *Token* push y notificaciones (`…/current/push-token`, aviso de prueba) y correo.
- Pantalla del historial de seguridad y sesiones activas (RF-NUC-14).
- Claves de API (`fgr_…`), MCP, sincronización e idempotencia general.
- Revocación por el administrador y desactivar usuarios (RF-NUC-18).

## Tareas

- [x] Reglas puras (PKCE, formato de códigos y *tokens*, destino de `/pair`) con pruebas.
- [x] Contrato, `API_REVISION` 7, `pnpm api:generate` y `CHANGES.md`.
- [x] Migración `core/0004` y `pnpm db:types`.
- [x] `@/core/devices`, `resolveActor` con Bearer y límites, con integración de seguridad.
- [x] Contraseña: casilla al cambiar y desvinculación al restablecer.
- [x] Limpieza horaria de códigos y dispositivos sin uso.
- [x] *Hooks* compartidos y web: `/pair`, `/account/devices` y casilla.
- [x] e2e: QR → canje → lista → revocar → *token* inútil; y aprobar en `/pair`.
- [x] Documentación, `docs/spec` y esta propuesta como aplicada.

## Verificación

- Integración contra PostgreSQL 18, haciendo de aplicación: PKCE (S256; verificador
  incorrecto, ausente o de otro código; `plain` rechazado; con mutación temporal), códigos
  de un solo uso también en carrera, caducidad, solo hash en la base, ligados a su usuario.
- *Tokens*: entropía, solo hash, fuera de registros y URL; caducidad, rotación, gracia y
  reutilización; revocación inmediata; usuario desactivado; Bearer con cookie; Bearer mal
  formado y su límite; lo reservado a la sesión web; dispositivos de otro usuario.
- La batería de rutas de hogar con usuario ajeno, repetida con un actor de dispositivo.
- `pnpm check`, `build`, `db:types:check`, `test:int`, `test:e2e` e `image:check`.

# 0011 — Claves de API: implementación propia y qué se decidió sin revisión

- **Estado:** aplicado; diez decisiones **confirmadas por el mantenedor el 2026-12-20** (apartado 3).
- **Fecha:** 2026-12-09
- **Ámbito:** `@/core/api-keys`, `@/core/auth` (`resolveActor`), `@/core/entities`. Cambio: [`docs/cambios/2026-12-09-claves-de-api.md`](../cambios/2026-12-09-claves-de-api.md).

## 1. El problema del diseño anterior

`03-tenancy-y-seguridad.md` (apartado 5.1) y `01-stack.md` preveían las claves de API con el
plugin `apiKey` del paquete `@better-auth/api-key`. Al implementarlas pesó más lo contrario:

- Las credenciales de dispositivo ya se hicieron a mano (`@/core/devices`): generación con
  `randomBytes`, solo sha256 en la base de datos, comparación en tiempo constante y
  validación contra la tabla en cada petición. Las claves de API son el mismo problema, más
  simple (no rotan). Dos mecanismos distintos para lo mismo son dos cosas que auditar.
- El plugin trae sus propias rutas bajo `/api/auth/*`, que hoy es una lista blanca de dos
  rutas, y su propio límite de peticiones, formato de tabla y metadatos. Lo que el proyecto
  necesita (alcance por hogar con 404 idéntico, «solo con sesión web», el límite de `Bearer`
  fallidos por IP ya existente) habría que construirlo igualmente alrededor.
- Sería una dependencia más en la imagen para unas ochenta líneas de lógica.

## 2. Lo decidido

| Asunto | Decisión |
|---|---|
| Formato | `fgr_` + 32 bytes de `randomBytes` en base64url (256 bits). Patrón único en `@fogarr/core/kernel` |
| Almacenamiento | Tabla propia `core_api_key` (migración `core/0007`): `keyHash` (sha256, índice único), `prefix` (`fgr_` y cuatro caracteres, solo para reconocerla), `scopeHouseholdId` anulable, `expiresAt`, `lastUsedAt`, `lastIp`, `revokedAt`, `revokedReason`. Es global (del usuario), como `core_device`: sin `householdId` y sin política RLS |
| Validación | En cada petición, en `resolveApiKeyAccess`: sin JWT ni caché, revocar es inmediato. Lo que no tiene forma de clave no llega a la base de datos |
| Actor | `{ kind: "api", userId, deviceId: null, apiKey: { id, householdId } }`. El miembro y los permisos son los del usuario, leídos en cada petición |
| Alcance por hogar | `loadHouseholdContext` responde 404 si el hogar no es el de la clave, antes de consultar nada: el mismo 404 que un hogar ajeno o inexistente |
| Gestión | `apiKeys.*` exige sesión web (`isWebSession`); crear exige además el origen propio (`WEB_ONLY_API_ROUTES`) |
| Fallos | Todo fallo es `InvalidCredentialError("invalid")` → 401 `UNAUTHORIZED` y cuenta para el límite de `Bearer` fallidos por IP |
| Trazas | `core_security_event` (`apiKey.created`, `apiKey.revoked`) con el identificador de la fila; nunca la clave, el prefijo ni el hash |

## 3. Decisiones conservadoras, confirmadas por el mantenedor el 2026-12-20

1. **No se usa `@better-auth/api-key`.** Sigue en el catálogo de `pnpm-workspace.yaml` sin instalar, y ahí se queda (confirmado el 2026-12-20).
2. **Cambiar la contraseña revoca todas las claves de la cuenta, sin casilla**; restablecerla, también. Quien conocía la contraseña pudo crear una clave: si sobreviviera al cambio, el cambio no echaría al intruso. Coste: los scripts del usuario dejan de funcionar y hay que crearles otra clave.
3. **Una clave limitada a un hogar no toca la cuenta.** Fuera de su hogar solo lee `me` y la lista de hogares, recortadas a ese hogar; cualquier otra ruta sin hogar responde 403 (lista cerrada `SCOPED_API_KEY_ACCOUNT_ROUTES`: una ruta de cuenta nueva queda fuera hasta que se añada).
4. **Una clave sin límite hace lo que su usuario** fuera de la seguridad de la cuenta: cambia el perfil y crea hogares. No cambia la contraseña, no empareja ni lista ni desvincula dispositivos, no gestiona claves y no canjea invitaciones.
5. **No hay claves sin caducidad** (30, 90 o 365 días), **como mucho 25 vivas por cuenta** (409 `API_KEY_LIMIT`) **y 10 creaciones por usuario cada 10 minutos**. La especificación no fijaba topes.
6. **Cuenta desactivada**: la clave deja de autenticar. Desde que un administrador puede desactivar cuentas (RF-NUC-18, `docs/cambios/2026-12-20-administracion-de-la-instancia.md`), además **se revoca** (`USER_DISABLED`), igual que los dispositivos: reactivar la cuenta no la recupera. (Hasta entonces no se revocaba.)
7. **Un único 401.** Revocada, caducada, desconocida y mal formada responden lo mismo; no hay un `API_KEY_REVOKED` equivalente a `DEVICE_REVOKED`, porque un script no tiene datos locales que borrar.
8. **Las claves revocadas o caducadas hace más de 30 días se borran** en la limpieza horaria. El historial de seguridad conserva el alta y la revocación.
9. **`core.apiKey.manage` no es un permiso de hogar.** La matriz de la especificación lo da a todos los roles con cuenta y es «de usuario»: se implementa como «sesión web de una cuenta que no es de invitado», sin clave en el descriptor de permisos.
10. **`entities.resolve`** devuelve `{ items, nextCursor }` (la forma de toda colección) y un `href` completo, `/h/{householdId}/…`, igual que `path` en las notificaciones; del núcleo solo resuelve `member` (cualquier estado, porque el historial sigue nombrando a quien salió). El título de una entidad de módulo es su nombre, que es un dato y no se traduce.

Además, al salir de un hogar o ser expulsado se revocan las claves limitadas a ese hogar (RF-NUC-39); las que valen para todos los hogares del usuario siguen vivas y en ese hogar responden 404.

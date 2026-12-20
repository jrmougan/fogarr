# Claves de API personales, la API como contrato y resolver entidades

- **Estado:** aplicado (PR #25)

## Por qué

Undécimo cambio de la fase 1. Un script no tiene cómo usar la API: `resolveActor` rechaza
todo `fgr_…`. Faltan además dos piezas MVP: probar que `/api/v1` es el mismo contrato para
la web y para un script, y la ruta que resuelve entidades.

## RF afectados

- RF-NUC-140: se implementa (servidor y web). El fragmento para clientes MCP queda para el servidor MCP (v1).
- RF-NUC-142: se completa con pruebas (mismas rutas, validaciones y permisos; clave acotada).
- RF-NUC-164: se implementa en el servidor, con su *hook*; ninguna pantalla lo usa todavía.
- RF-NUC-39: parcial; se revocan las claves acotadas al hogar al causar baja.
- RF-NUC-13: cambia; cambiar o restablecer la contraseña revoca las claves. Se edita en `docs/spec`.
- RF-NUC-67: parcial; sección «Claves de API» de `/account`.
- RF-NUC-148: solo `actorKind = "api"` en la actividad (ya lo daba el bus). El límite por clave sigue en v1.
- RNF-NUC-01 y RNF-NUC-02: la batería de rutas de hogar y la de secretos, repetidas con claves.
- RF-NUC-141 (solo lectura) y RF-NUC-143 a RF-NUC-147 (MCP): no entran (v1).

## Decisiones conservadoras, confirmadas el 2026-12-20

Se aplica sin revisión previa; el detalle está en `docs/decisiones/0011-claves-de-api-propias.md`:

- **Implementación propia**, como los dispositivos, y no el plugin `@better-auth/api-key`
  que nombraba la arquitectura: no abre rutas de Better Auth ni añade dependencias.
- **Cambiar la contraseña revoca todas las claves**, sin casilla; restablecerla, también.
- **Una clave limitada a un hogar no toca la cuenta**: fuera de su hogar solo lee `me` y
  la lista de hogares (recortadas); el resto de rutas sin hogar responde 403.
- **Una clave sin límite** sí cambia el perfil y crea hogares.
- **Sin claves eternas.** Tope de 25 claves vivas y de 10 creaciones cada 10 minutos.
- **Cuenta desactivada**: la clave no autentica, pero no se revoca.
- **Un 401 único**: revocada, caducada, desconocida o mal formada no se distinguen.
- **Las revocadas o caducadas se borran a los 30 días.**
- `core.apiKey.manage` no existe como permiso de hogar: es de usuario y equivale a
  «sesión web de una cuenta que no es de invitado».
- `entities.resolve` devuelve `{ items, nextCursor }` y `href` completo (`/h/{id}/…`),
  como `path` en las notificaciones; del núcleo solo resuelve `member`.

## Alcance

- **Contrato** (aditivo, `API_REVISION` 11): `apiKeys.list`, `apiKeys.create`,
  `apiKeys.remove` y `entities.resolve`; `me.changePassword` devuelve `revokedApiKeys`.
  Error nuevo: `API_KEY_LIMIT` (409).
- **Esquema**: migración `core/0007`, tabla `core_api_key` (global, del usuario, sin RLS):
  sha256 de la clave, prefijo visible, hogar opcional, caducidad, último uso y revocación.
- **Servidor**: `@/core/api-keys` (generación con `randomBytes`, solo sha256, comparación
  en tiempo constante, validación en cada petición) y `@/core/entities`. `resolveActor`
  acepta `fgr_…` como actor `api`; los fallos cuentan para el límite de `Bearer` por IP.
  `loadHouseholdContext` responde 404 fuera del hogar de la clave. Gestionar claves exige
  sesión web; crear una exige además el origen propio. Respuestas `private, no-store`.
- **Web**: `/account/api-keys` (crear, ver una vez, lista y revocar) y el aviso de claves
  revocadas en `/account/security`.
- **Documentación**: `AGENTS.md`, registros de cambios, arquitectura y `docs/spec`.

## Fuera de alcance

- `apps/mobile`: no se toca.
- Servidor MCP y fragmento de configuración; claves de solo lectura; límite de peticiones
  por clave; marca «mediante API» en una página de actividad (v1).
- Desactivar usuarios y borrar la cuenta (v1): cuando existan, revocarán las claves.
- Usar `entities.resolve` en pantallas.
- Retirar `@better-auth/api-key` del catálogo: lo decide el mantenedor.

## Tareas

- [x] Reglas puras (formato, caducidades, prefijo visible) con pruebas.
- [x] Contrato, `API_REVISION` 11, `pnpm api:generate` y `CHANGES.md`.
- [x] Migración `core/0007` y `pnpm db:types`.
- [x] `@/core/api-keys`, `resolveActor` con `fgr_…` y alcance por hogar, con integración de seguridad.
- [x] Contraseña y baja de un miembro: revocación de claves.
- [x] `@/core/entities` y `entities.resolve`.
- [x] Limpieza horaria de claves revocadas o caducadas.
- [x] *Hooks* compartidos y web: `/account/api-keys`.
- [x] e2e: crear → ver una vez → usar → revocar → clave inútil.
- [x] Documentación, `docs/spec`, decisión `0011` y esta propuesta como aplicada.

## Verificación

- Integración contra PostgreSQL 18, haciendo de script: la clave solo en la respuesta de
  creación (ni base de datos, ni registros, ni listas, ni actividad, ni idempotencia);
  solo sesión web para gestionarlas; lo que una clave no puede; revocación inmediata,
  caducidad y cuenta desactivada; alcance por hogar con 404 idéntico; nunca más permisos
  que su usuario, también al bajar de rol o salir; claves ajenas; el mismo 401 y su límite
  por IP; la cookie se ignora; sin `Origin`; rutas solo web cerradas.
- La batería de rutas de hogar con usuario ajeno, repetida con claves de API.
- `pnpm check`, `build`, `db:migrate`, `db:types:check`, `test:int` y `test:e2e`.

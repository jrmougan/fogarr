# Invitaciones a un hogar y registro por invitación

- **Estado:** aplicado (PR #13)

## Por qué

Tercer cambio de la fase 1. Solo existe el usuario del asistente y un hogar solo gana
miembros sin cuenta: sin invitaciones ni registro no hay hogar compartido que probar.

## RF afectados

- RF-NUC-45: se implementa la clase `MEMBER`; la clase `GUEST` sigue aplazada (`0008`).
- RF-NUC-46: se implementa. Listar y revocar valen también con el hogar no activo.
- RF-NUC-47: se implementa en servidor y web, salvo lo relativo a la aplicación móvil.
- RF-NUC-48: se implementa salvo el evento `core.member.joined` y la notificación.
- RF-NUC-10: se implementan las tres políticas; crear cuentas desde `/admin` es RF-NUC-18 (v1).
- RF-NUC-40: se implementa (v1): el índice único de `core_member` obliga a decidir el reingreso.
- RF-NUC-20: parcial; el hogar personal no admite invitaciones y nace con cada cuenta.
- RF-NUC-23: se completa en la web con «Tengo una invitación».
- RF-NUC-31: el tope de miembros también se aplica al canjear.
- RF-NUC-67: parcial; sección «Invitaciones» de los ajustes del hogar.
- RF-NUC-25: cambia; listar y revocar invitaciones se suman a lo permitido en `ARCHIVED`.
- RNF-NUC-01 y RNF-NUC-02: parcial; rutas nuevas en el recorrido de aislamiento, tokens solo
  como sha256 y límites por IP.

En `docs/spec/01-nucleo.md` cambian RF-NUC-25, RF-NUC-47, el apartado 5.1 (ruta de
registro) y la regla de `ARCHIVED` del apartado 7.

## Preguntas bloqueantes

El mantenedor pidió continuar sin revisión previa. Se aplica la opción conservadora; las
casillas indican «aplicado así», NO «confirmado»:

- [x] **Datos del hogar sin sesión** (pendiente de confirmar). RF-NUC-47 solo los enseña
  «con sesión»: la vista previa sin sesión devuelve únicamente el estado del enlace.
- [x] **Quien invita pierde el rol** (pendiente de confirmar). Si al canjear ya no podría
  crear esa invitación (baja, o degradado), el enlace cuenta como revocado.
- [x] **Correo ya registrado** (pendiente de confirmar). El registro responde lo mismo
  exista o no el correo y no abre sesión; la web inicia sesión después.
- [x] **Registro sin consumir el enlace** (pendiente de confirmar). RF-NUC-47 pide crear la
  cuenta y unirse después: un enlace válido permite crear varias cuentas hasta que se agote.

## Alcance

- **Kernel**: `evaluateInvite`, `canInviteWithRole` y política de registro, con pruebas.
- **Contrato** (aditivo, `API_REVISION` 4): `invites.list`, `.create`, `.revoke` (hogar);
  `invites.preview` y `registration.register` (públicas); `invites.claim` (con sesión);
  `meta.get` añade `features.registration`.
- **Esquema**: migración `core/0003` con los `CHECK` de rol de `core_household_invite` que
  la especificación describe (nunca `OWNER`; `GUEST` solo con clase `GUEST`). Sin tablas nuevas.
- **Servidor**: `@/core/invites` (servicios de hogar con `ctx.db`; `resolveInvite` único para
  vista previa y canje; canje con el hogar bloqueado y consumo condicional); alta de usuario
  por el mismo camino que el asistente (usuario, cuenta y hogar `PERSONAL` en una
  transacción); límites por IP en vista previa, canje y registro. No se abre ninguna ruta
  nueva de Better Auth.
- **Web**: `/h/{id}/settings/invites`, página pública `/i/{token}` (unirse, iniciar sesión o
  crear cuenta), `/register` con `FOGARR_REGISTRATION=open` y «Tengo una invitación» en el
  selector.
- **Documentación**: `AGENTS.md`, `CHANGELOG.md`, `packages/api/CHANGES.md` y `docs/spec`.

## Fuera de alcance

- Envío por correo (RF-NUC-49, v1): el enlace se copia y se comparte; `sentToEmail` no se usa.
- Vincular una cuenta a un miembro sin cuenta (RF-NUC-33, v1): `claimMemberId` sigue sin uso.
- Bienvenida tras unirse (RF-NUC-04), actividad (RF-NUC-113), eventos y notificaciones.
- Alta de usuarios por el administrador (RF-NUC-18), contraseñas (RF-NUC-13), sesiones, 2FA,
  SSO, dispositivos, efímeros e invitados `GUEST`, y la aplicación móvil.
- El correo de los miembros para `ADMIN` (RF-NUC-30) y la verificación del correo.

## Tareas

- [x] Kernel: reglas de invitación y de registro, con pruebas unitarias.
- [x] Contrato, `API_REVISION` 4, `pnpm api:generate` y `CHANGES.md`.
- [x] Migración `core/0003` y `pnpm db:types`.
- [x] Servicios de invitaciones del hogar (listar, crear, revocar) e integración.
- [x] `resolveInvite`, vista previa y canje atómico, con integración de seguridad.
- [x] Registro según `FOGARR_REGISTRATION`, compartiendo el alta con el asistente.
- [x] *Hooks* compartidos y web: ajustes, `/i/{token}`, `/register`, selector.
- [x] e2e: crear invitación → registro en un navegador limpio → dentro con su rol → enlace gastado.
- [x] `AGENTS.md`, `CHANGELOG.md`, `docs/spec` y esta propuesta como aplicada.

## Verificación

- Integración: token de un solo uso, caducidad, revocación, solo el hash en la base de datos
  y nada en los registros; rol exacto y nunca `OWNER`; dos canjes simultáneos crean un
  miembro; tope de miembros; sin duplicados; vista previa sin datos del hogar sin sesión;
  límites por IP; registro sin enumeración y con las reglas de contraseña del asistente; sin
  invitación válida no hay cuenta; aislamiento y CSRF de las rutas nuevas.
- `pnpm check`, `pnpm build`, `pnpm db:types:check`, `pnpm test:int`, `pnpm test:e2e` y
  `pnpm image:check` en verde.
